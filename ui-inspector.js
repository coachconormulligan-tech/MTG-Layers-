/* Highlight (in red) anything in a computed state that deviates from the printed Base State. What differs is always marked
   (.state-new, .state-ability-new); the switch only says whether the marks have their color, so nothing is drawn again. */
let _highlightChanges = true;
function toggleHighlightChanges() {
  _highlightChanges = !_highlightChanges;
  document.body.classList.toggle('no-highlight', !_highlightChanges);
  document.querySelectorAll('.insp-highlight-toggle').forEach(b => b.setAttribute('aria-checked', _highlightChanges));
}

function _renderHighlightToggleBtn() {
  return `<button class="insp-highlight-toggle" role="switch" aria-checked="${_highlightChanges}"`
    + ` onclick="event.stopPropagation(); toggleHighlightChanges()"`
    + ` title="Highlight everything that differs from the printed Base State">`
    + `Highlight changes${SWITCH_HTML}</button>`;
}

/* Word / non-word tokens, a mana symbol being one, so a text-changed ability (Mind Bend: "Human" -> "Vampire")
   is diffed against its printed origin and only the swapped word reddens. */
function _tokenizeForDiff(s) {
  return s.match(/\{[^}]*\}|[A-Za-z0-9']+|[^A-Za-z0-9'{]+|\{/g) || [];
}

/* The layers opened by hand (or from a card's menu), by id ('7' is the group, 'base' the printed card). They stay open while the
   same card is shown, whatever changes on the board; another card starts closed (selectInspected, ui-core.js). */
const _openLayers = new Set();
function toggleInspLayer(head) {
  const section = head.parentElement;
  const closed = section.classList.toggle('collapsed');
  head.setAttribute('aria-expanded', !closed);
  if (closed) _openLayers.delete(section.dataset.layer); else _openLayers.add(section.dataset.layer);
}

/* On a phone only the layers that changed the card are listed, until all are asked for. */
let _allLayersShown = false;
function toggleAllLayers() {
  _allLayersShown = !_allLayersShown;
  renderInspector();
}

/* [KEY: FIRE-BUTTONS]
   On a phone an ability that can be fired is itself the button that fires it, in the card's details (no button
   beside it, and none in the menu with Tap and Counters): [{ text: the ability as the state has it, verb, off: why it can't be used, note, run }]. */
function _firesOf(key) {
  const ref = zoneRef(key), perm = ref ? null : Battlefield.getPermById(key);
  const item = (it) => ({ text: it.text, verb: /^(?:Trigger|Activate)\b/.test(it.label) ? it.label.split(' ')[0] : 'Trigger', off: it.off, run: it.run });
  if (ref) {
    if (!ref.commander || Battlefield.commanderOnBattlefield(ref.commander)) return [];
    // (Its lines say "this card" where the item has the printed name.)
    const lines = zoneCardState(ref).final.abilities.filter(t => /in the command zone or on the battlefield/i.test(t));
    return _eminenceItems(ref).map((it, i) => ({ ...item(it), text: lines[i] || it.text }));
  }
  if (!perm || perm.isSpell) return [];
  if (perm.isEmblem) return buildEmblemMenuItems(perm, true).map(item);
  if (perm.isManualEffect) return [];
  const abilities = Battlefield.getAllFinalStates().get(key)?.abilities || [];
  return abilitiesToFire(key).map(a => ({ text: abilities[a.ab.index], full: a.ab.fullText, verb: a.verb,
    off: a.off, note: a.limit !== null ? `${a.count}/${a.limit}` : '', run: a.run }));
}

/* An ability as the button it is: its words, under what a press does with it (not said twice: "Equip {1}"). */
function _fireBtn({ verb, off, note }, words, attrs) {
  const said = !note && words.replace(/<[^>]*>/g, '').trim().toLowerCase().startsWith(verb.toLowerCase());
  return `<button class="fire-btn" ${attrs}${off ? ` disabled title="${escapeAttr(off)}"` : ''}>`
    + (said ? '' : `<span class="fire-verb">${escapeHtml(verb)}${note ? ` ${note}` : ''}</span>`) + `<span class="fire-words">${words}</span></button>`;
}

/* The abilities of one card that can be fired, handed out line by line. of(text, words): the line as a button, or '' where there is nothing
   to fire; rest(words of a text): those that are on no line. */
function _fireButtons(key) {
  const left = _firesOf(key).map((f, i) => ({ ...f, i }));
  const html = (f, words) => _fireBtn(f, words, `onclick="fireFromDetails('${escapeAttr(key)}', ${f.i})"`);
  // (Two of the same ability are two lines, a button each; a line with two abilities is said, with a button for each under it.)
  const take = (text) => {
    const same = left.filter(f => f.text === text), kinds = new Set(), out = [];
    for (const f of same) {
      const kind = f.verb + (f.full || '');
      if (kinds.has(kind)) continue;
      kinds.add(kind);
      out.push(...left.splice(left.indexOf(f), 1));
    }
    return out;
  };
  return {
    of: (text, words, say) => { const got = take(text); return got.length === 1 ? html(got[0], words) : got.length ? words + got.map(f => html(f, escapeHtml(say(f.full || f.text)))).join('') : ''; },
    rest: (say) => left.splice(0).map(f => `<div class="state-ability-line has-fire">${html(f, escapeHtml(say(f.full || f.text || '')))}</div>`),
  };
}

/* The lines under an ability that are part of it, its modes and the rows of its dice table, belong in its button. */
function _joinFireLines(lines) {
  const text = (html) => html.replace(/<[^>]*>/g, '').trim(), end = '</span></button></div>', out = [];
  let open = -1;   // the ability the lines after it may be part of
  for (const html of lines) {
    const m = /^<div class="state-ability-line([^"]*)"[^>]*>([\s\S]*)<\/div>$/.exec(html);
    const fires = !!m && m[1].includes('has-fire');
    if (m && !fires && open >= 0 && /^(?:\u2022|\d+(?:[\u2014\u2013-]\d+)? \|)/.test(text(html))) {
      out[open] = out[open].slice(0, -end.length) + `<span class="fire-part${m[1]}">${m[2]}</span>` + end;
      continue;
    }
    // (A choice made as the card entered has an ability of its own at each bullet.)
    open = fires && html.endsWith(end) && !/<span class="fire-words">\s*\u2022/.test(html) ? out.length : -1;
    out.push(html);
  }
  return out;
}

/* Fired from the details: the board shows what came of it, and asks for the targets there. */
function fireFromDetails(key, i) {
  const f = _firesOf(key)[i];
  if (!f || f.off) return;
  showPhoneView('board');
  f.run();
}
/* [END: FIRE-BUTTONS] */

/* The effects of a layer that reach the card shown, by their sources' names, each once. */
function _layerReached(layers) {
  return [].concat(layers).flatMap(l => l.applicationLog).filter(a => a.changes.length || a.appliedToInspected);
}
function _layerSources(layers) {
  return [...new Set(_layerReached(layers).map(_logSourceName))];
}

/* The log has an entry a keyword, but "Creatures you control have flying and haste" is one effect. */
function _effectKey(entry) {
  return `${entry.sourceId || entry.source}|${entry.timestamp}`;
}

function _effectCount(layers) {
  const n = new Set(_layerReached(layers).map(_effectKey)).size;
  return n ? `${n} effect${n === 1 ? '' : 's'}` : '';
}

function _logSourceName(entry) {
  const perm = entry.sourceId ? Battlefield.getPermById(entry.sourceId) : null;
  return perm && perm.label ? `${entry.source} ${perm.label}` : entry.source;
}

let _orderShowAll = false;
function toggleOrderShowAll() {
  _orderShowAll = !_orderShowAll;
  // Only each layer's body is re-rendered: collapsed state and scroll position stay
  const zone = zoneSelection();
  const result = zone ? zoneCardState(zone) : Battlefield.evaluate();
  if (!result) return;
  const isRulesMode = Battlefield.explanationMode === 'rules';
  const cardName = _stateName(result.base, Battlefield.getPermById(Battlefield.inspectedId) || result.base);   // (a face-down one is called by its card here)
  document.querySelectorAll('.insp-section').forEach(section => {
    const badge = section.querySelector('.layer-badge');
    if (!badge) return;
    const layerId = badge.textContent.trim();
    const layer = result.layers.find(l => String(l.id) === layerId);
    if (!layer) return;
    const body = section.querySelector('.insp-section-body');
    if (body) drawInto(body, renderLayerBody(layer, isRulesMode, cardName, result.base, Battlefield.inspectedId), drawSymbols);
  });
}

/* The header (title, illustrator, thumbnail, flip buttons) of a fired ability or spell. */
function _pseudoHeaderHtml(inspPerm) {
  return `<div class="insp-header">
      <div class="insp-title-block">
        <h2 class="insp-title">${escapeHtml(inspPerm.name)}${inspPerm.fullCardName ? `<span class="insp-split-full-name"> (${escapeHtml(inspPerm.fullCardName)})</span>` : ''}</h2>
        ${inspPerm.illustrator ? `<div class="insp-illustrator">Illus. ${escapeHtml(inspPerm.illustrator)}</div>` : ''}
      </div>
      ${inspPerm.imageUri ? `<img src="${pictureOf(inspPerm)}" class="insp-thumb" alt="">` : ''}
      ${inspPerm.isTransformable ? `<button class="insp-flip-btn" onclick="flipCard('${inspPerm.id}')" title="Transform / Flip">Flip</button>` : ''}
      ${inspPerm.isChooseableFace ? `<button class="insp-flip-btn" onclick="switchSplitFace('${inspPerm.id}')" title="Switch to other half">Switch half</button>` : ''}
    </div>`;
}

/* What an effect of a spell or fired ability does, in words ("+3/+3", "Forest Saproling"). An amount that is worked out ("+X/+0, where X is …")
   and what is no effect in a layer (_isMarkerOnly: "It phases out") are said in the card's own sentence. */
function _effectWords(eff) {
  const p = eff.params || {};
  const signed = n => typeof n === 'number' && n < 0 ? `${n}` : `+${n}`;
  const own = String(eff.desc || '').split(' Applies to: ')[0];
  const sentence = () => effectWords(eff, Battlefield.getAllFinalStates()) || own;
  if (_doesNoLayer(eff)) return own || sentence();
  if (eff.type === EFFECT_TYPE.MODIFY_PT || eff.type === EFFECT_TYPE.SET_PT || eff.type === EFFECT_TYPE.CDA_PT) {
    const plain = Number.isFinite(p.power) && Number.isFinite(p.toughness) && Object.keys(p).every(k => k === 'power' || k === 'toughness');
    if (plain) return eff.type === EFFECT_TYPE.MODIFY_PT ? `${signed(p.power)}/${signed(p.toughness)}` : `${p.power}/${p.toughness}`;
    return sentence() || 'Power and toughness';
  }
  if (typeof p.ability === 'string') return p.ability;
  const words = [p.supertypes, p.types, p.subtypes, p.colors].filter(Array.isArray).flat();
  return words.length ? words.join(' ') : sentence() || eff.type.replace(/_/g, ' ');
}
/* A marker: something done once, or a rule for a player, that the site keeps as an effect only for its lists. */
const _doesNoLayer = (eff) => _isMarkerOnly(eff) || !!(eff._isAttachTracker || eff._playerRule);

/* Whom an effect of a spell or fired ability reaches, in words. */
function _effectReaches(eff) {
  const p = eff.params || {};
  const names = (ids) => ids.map(id => Battlefield.getPermById(id)).filter(Boolean).map(t => t.name + (t.label ? ' ' + t.label : '')).join(', ');
  const picked = names([...new Set([eff.targetId, ...(eff.targetIds || []), p.exchangeTargetA, p.exchangeTargetB].filter(Boolean))]);
  return picked || (eff.scope === 'global' ? 'All matching' : eff.selfTarget ? 'Itself' : 'No target chosen');
}

/* The details of a spell or fired ability: what its row in the list of cards asks (the same lists, spellAsksHtml), then one row per effect. */
function _effectsSectionHtml(spellEffects, inspPerm) {
  const asks = spellAsksHtml(inspPerm);
  // (The effects of a mode that is not chosen do nothing.)
  const shown = spellEffects.filter(eff => !eff.disabled);
  if (!asks && !shown.length) return '';
  let html = `<div class="insp-section">
        <div class="insp-section-head"><h3>${shown.length ? `Effects produced (${shown.length})` : 'Targets and choices'}</h3></div>
        <div class="insp-section-body"><div class="state-block">` + asks;
  for (const eff of shown) {
    const label = _doesNoLayer(eff) ? '' : `<span class="state-label">${escapeHtml(LAYER_MAP[eff.layer]?.name || eff.layer)}:</span>`;
    html += `<div class="state-row">
          ${label}
          <span>${escapeHtml(capitalizeFirst(_replaceYouControl(_effectWords(eff), eff.sourceId || inspPerm.id)))} → <em>${escapeHtml(_effectReaches(eff))}</em></span>
        </div>`;
  }
  return html + `</div></div></div>`;
}

/* [KEY: INSPECTOR-UI] */
function renderInspector() {
  document.getElementById('inspector').classList.toggle('insp-changed-only', isPhoneLayout() && !_allLayersShown);
  drawInto(document.getElementById('inspector'), _inspectorHtml(), (root) => {
    drawSymbols(root);   // mana symbols as pictures (ui-helpers.js)
    addPickButtons(root);
    addCardPicker(root);
  });
}

function _inspectorHtml() {
  const zone = zoneSelection();
  if (zone) return _zoneInspectorHtml(zone);

  const inspPerm = Battlefield.inspectedId ? Battlefield.getPermById(Battlefield.inspectedId) : null;
  // A triggered/activated ability pseudo-perm gets a simplified view, no layer inspector
  if (inspPerm?.isManualEffect && !inspPerm.isSpell) {
    const spellEffects = Battlefield.effects.filter(e => e.sourceId === inspPerm.id);
    const detailLabel = inspPerm.isTriggeredAbility ? 'Triggered Ability'
      : inspPerm.isActivatedAbility ? 'Activated Ability' : inspPerm.isEmblem ? _emblemWord(inspPerm) : 'Spell Details';
    const fires = isPhoneLayout() && inspPerm.isEmblem ? _fireButtons(inspPerm.id) : null, rooms = fires ? fires.rest(t => _replaceYouControl(t, inspPerm.id)) : [];
    const sourcePerm = inspPerm.abilitySourceId
      ? Battlefield.getPermById(inspPerm.abilitySourceId) : null;
    let html = _pseudoHeaderHtml(inspPerm);
    html += `<div class="insp-section">
      <div class="insp-section-head insp-section-head-row">
        <h3>${detailLabel}</h3>
        ${inspPerm._firedAtSnapshot && !isPhoneLayout() ? _renderSnapshotCameraBtn(inspPerm.id) : ''}
      </div>
      <div class="insp-section-body">
        <div class="state-block">`;
    if (sourcePerm) html += `<div class="state-row"><span class="state-label">Source:</span> ${escapeHtml(sourcePerm.name)}</div>`;
    if (inspPerm.abilityFullText) {
      html += `<div class="state-row"><span class="state-label">Full Ability:</span></div>
        <div class="state-oracle">${escapeHtml(_replaceYouControl(inspPerm.abilityFullText, inspPerm.abilitySourceId || inspPerm.id))}</div>`;
    }
    if (!inspPerm.isTriggeredAbility && !inspPerm.isActivatedAbility) {
      html += `<div class="state-row"><span class="state-label">Type:</span> ${escapeHtml([...inspPerm.printedSupertypes, ...inspPerm.printedTypes].join(' '))}${inspPerm.printedSubtypes.length ? ' — ' + escapeHtml(inspPerm.printedSubtypes.join(' ')) : ''}</div>
          <div class="state-row"><span class="state-label">Mana value:</span> ${_manaValueHtml({ ...inspPerm, manaValue: getSpentToCast(inspPerm) })}</div>`;
    }
    html += `<div class="state-row"><span class="state-label">Effect Text:</span></div>
          ${rooms.length ? rooms.join('')
            : `<div class="state-oracle">${escapeHtml(_replaceYouControl(inspPerm.oracleText || '(none)', inspPerm.abilitySourceId || inspPerm.id))}</div>`}
        </div>
      </div>
    </div>`;
    return html + _effectsSectionHtml(spellEffects, inspPerm);
  }

  // A real spell (isSpell, not isManualEffect) gets a Spell Details prefix above the full layer inspector
  const result = Battlefield.evaluate();
  let spellPrefix = '';
  if (inspPerm?.isSpell) {
    const spellEffects = Battlefield.effects.filter(e => e.sourceId === inspPerm.id);
    spellPrefix += _pseudoHeaderHtml(inspPerm);
    if (result) {
      const isRulesMode = Battlefield.explanationMode === 'rules';
      spellPrefix += `<div class="insp-section insp-final">
        <div class="insp-section-head insp-section-head-row">
          <h3>Final State on the Stack</h3>
          <span class="insp-head-actions">${_renderHighlightToggleBtn()}${inspPerm._firedAtSnapshot && !isPhoneLayout() ? _renderSnapshotCameraBtn(inspPerm.id) : ''}</span>
        </div>
        <div class="insp-section-body">
          ${renderStateBlock(result.final, isRulesMode, result.final.name, result.base, true)}
          ${result.final.types.includes('Creature') ? `<div class="insp-final-pt">${_finalPtHtml(result.final, result.base)}</div>` : ''}
        </div>
      </div>`;
    }
    spellPrefix += _effectsSectionHtml(spellEffects, inspPerm);
  }

  if (!result) {
    const none = !Battlefield.permanents.some(p => !p.isEmblem);
    return `<div class="insp-empty">
      ${isPhoneLayout() ? `<button class="btn" onclick="${none ? 'startCardSearch()' : 'openCardPicker()'}">${none ? 'Add a card' : 'Choose a card'}</button>`
        : '<div>Choose a card to see its layers</div>'}
    </div>`;
  }

  const isRulesMode = Battlefield.explanationMode === 'rules';
  const perm = Battlefield.getPermById(Battlefield.inspectedId);
  const inspFs = perm ? Battlefield.getAllFinalStates().get(perm.id) : null;

  let html = spellPrefix;

  if (!spellPrefix) {
    const title = perm ? _stateName(result.final, perm) : result.final.name;
    const turns = perm ? Battlefield.turnsOver(perm.id) : '', noTurn = turns ? Battlefield.againstRules(perm.id, 'transform') : '';
    html += `<div class="insp-header">
    <div class="insp-title-block">
      <h2 class="insp-title">${result.final.name !== result.base.name ? `<span class="state-new">${escapeHtml(title)}</span>` : escapeHtml(title)}${inspFs?.copySource ? '<span class="insp-copy-label"> (Copy)</span>' : ''}${perm?.fullCardName ? `<span class="insp-split-full-name"> (${escapeHtml(perm.fullCardName)})</span>` : ''}${_allNamesChipHtml(result.final, result.base)}</h2>
      ${perm?.illustrator ? `<div class="insp-illustrator">Illus. ${escapeHtml(perm.illustrator)}</div>` : ''}
    </div>
    ${perm?.imageUri ? `<img src="${pictureOf(perm, inspFs)}" class="insp-thumb" alt="">` : ''}
    ${turns ? `<button class="insp-flip-btn" onclick="flipCard('${perm.id}')" ${perm.isFaceDown ? 'disabled ' : ''}title="${escapeAttr(noTurn ? `By the rules ${noTurn}.` : 'Transform / Flip')}">Flip</button>` : ''}
    ${perm?.isChooseableFace ? `<button class="insp-flip-btn" onclick="openDualOptionsPopup('${perm.id}')" title="Choose half">Choose half</button>` : ''}
  </div>`;
  }

  // Phased out (CR 702.26b): its effects apply to nothing and none reaches it, so the layers are empty
  if (perm?.phasedOut) {
    const host = perm.phasedOutWith ? Battlefield.getPermById(perm.phasedOutWith) : null;
    const against = Battlefield.againstRules(perm.id, 'phaseIn');
    html += `<div class="insp-section insp-phased">
      <div class="insp-section-body"><div class="state-block">
        <div class="state-row">Phased out${host ? ` with ${escapeHtml(host.name)}` : ''}: treated as though it doesn't exist (rule 702.26), so none of its abilities apply and no other effect reaches it.${host ? ' It phases in with ' + escapeHtml(host.name) + '.' : ''}</div>
        ${host ? '' : `<button class="insp-flip-btn" onclick="togglePhased('${perm.id}')">Phase in</button>${against ? `<div class="state-row">By the rules ${escapeHtml(against)}.</div>` : ''}`}
      </div></div>
    </div>`;
  }

  const room = perm && Battlefield.roomOf(perm.id);
  if (room) {
    html += `<div class="insp-section insp-rooms-section">
      <div class="insp-section-head" role="button" tabindex="0" aria-expanded="true" onclick="this.setAttribute('aria-expanded', !this.parentElement.classList.toggle('collapsed'))">
        <span class="insp-section-arrow">${uiIcon('chevron')}</span>
        <h3>Rooms</h3>
      </div>
      <div class="insp-section-body">
        ${room.faces.map((rf, i) => `
          <div class="insp-room-entry ${room.locked[i] ? 'insp-room-locked' : 'insp-room-unlocked'}">
            <div class="insp-room-header">
              <span class="insp-room-name">${escapeHtml(rf.name)}</span>
              <span class="insp-room-cost">${escapeHtml(rf.mana_cost)}</span>
              <button class="insp-room-toggle" onclick="toggleRoomLock('${perm.id}', ${i})">
                ${room.locked[i] ? 'Locked' : 'Unlocked'}
              </button>
            </div>
            ${rf.oracle_text ? `<div class="insp-room-oracle">${escapeHtml(rf.oracle_text).replace(/\n/g, '<br>')}</div>` : ''}
          </div>`).join('')}
      </div>
    </div>`;
  }

  if (!spellPrefix) {
    html += `<div class="insp-section insp-final">
      <div class="insp-section-head insp-section-head-row">
        <h3>Final Computed State</h3>
        <span class="insp-head-actions">${_renderHighlightToggleBtn()}</span>
      </div>
      <div class="insp-section-body">
        ${renderStateBlock(result.final, isRulesMode, perm ? _stateName(result.final, perm) : result.final.name, result.base, true, isPhoneLayout() && perm ? _fireButtons(perm.id) : null)}
        ${result.final.types.includes('Creature') ? `<div class="insp-final-pt">${_finalPtHtml(result.final, result.base)}</div>` : ''}
      </div>
    </div>`;
  }

  return html + _layerSectionsHtml(result, isRulesMode);
}

/* The layers, last first and closed, then the printed card. */
function _layerSectionsHtml(result, isRulesMode) {
  let html = '';
  const perm = zoneSelection() ? null : Battlefield.getPermById(Battlefield.inspectedId);
  const renderLayerSection = (layer) => {
    const hasChanges = layer.applicationLog.some(a => a.changes.length > 0);
    // An effect can apply with no visible delta ("gain control" of a creature you control): still green
    const appliesToInspected = layer.applicationLog.some(a => a.changes.length > 0 || a.appliedToInspected);
    const statusClass = appliesToInspected ? 'layer-changed' : 'layer-unchanged';
    return `<div class="insp-section ${statusClass}${_openLayers.has(String(layer.id)) ? '' : ' collapsed'}" data-layer="${layer.id}">
      <div class="insp-section-head" role="button" tabindex="0" aria-expanded="${_openLayers.has(String(layer.id))}" onclick="toggleInspLayer(this)">
        <span class="insp-section-arrow">${uiIcon('chevron')}</span>
        <h3>
          <span class="layer-badge">${layer.id}</span>
          ${escapeHtml(layer.name)}
          ${_layerTagHtml(hasChanges, appliesToInspected, layer)}
        </h3>
        <span class="layer-cr">${layer.cr}</span>
      </div>
      <div class="insp-section-body">
        ${renderLayerBody(layer, isRulesMode, perm ? _stateName(result.base, perm) : result.base.name, result.base, perm && perm.id)}
      </div>
    </div>`;
  };

  const reversed = [...result.layers].reverse();
  const seventh = reversed.filter(l => String(l.id).startsWith('7'));

  // The Layer 7 sub-layers go under one "Power/Toughness" accordion at the top, each keeping its own collapse state
  if (seventh.length) {
    const grpApplies = seventh.some(l => l.applicationLog.some(a => a.changes.length > 0 || a.appliedToInspected));
    const grpChanges = seventh.some(l => l.applicationLog.some(a => a.changes.length > 0));
    const grpStatus = grpApplies ? 'layer-changed' : 'layer-unchanged';
    html += `<div class="insp-section insp-layer-group ${grpStatus}${_openLayers.has('7') ? '' : ' collapsed'}" data-layer="7">
      <div class="insp-section-head" role="button" tabindex="0" aria-expanded="${_openLayers.has('7')}" onclick="toggleInspLayer(this)">
        <span class="insp-section-arrow">${uiIcon('chevron')}</span>
        <h3>
          <span class="layer-badge">7</span>
          Power/Toughness
          ${_layerTagHtml(grpChanges, grpApplies, seventh)}
        </h3>
        <span class="layer-cr">613.4</span>
      </div>
      <div class="insp-section-body insp-layer-group-body">
        ${seventh.map(renderLayerSection).join('')}
      </div>
    </div>`;
  }

  for (const layer of reversed) {
    if (String(layer.id).startsWith('7')) continue;
    html += renderLayerSection(layer);
  }

  html += `<div class="insp-section layer-base${_openLayers.has('base') ? '' : ' collapsed'}" data-layer="base">
    <div class="insp-section-head" role="button" tabindex="0" aria-expanded="${_openLayers.has('base')}" onclick="toggleInspLayer(this)">
      <span class="insp-section-arrow">${uiIcon('chevron')}</span>
      <h3>Base State (Printed Characteristics)</h3>
    </div>
    <div class="insp-section-body">
      ${renderStateBlock(result.base, isRulesMode, perm ? _stateName(result.base, perm) : result.base.name)}
    </div>
  </div>`;

  if (isPhoneLayout()) html += `<button class="insp-all-layers" onclick="toggleAllLayers()">${_allLayersShown ? 'Only the layers that changed it' : 'Show all layers'}</button>`;
  return html;
}

/* A card of a zone other than the battlefield (ui-zones.js): what applies to it there, layer by layer. */
function _zoneInspectorHtml(ref) {
  if (ref.entry?.isFaceDown) return '<div class="insp-header"><div class="insp-title-block"><h2 class="insp-title">Face-down card</h2></div></div>';
  const result = zoneCardState(ref), { base, final } = result;
  const isRulesMode = Battlefield.explanationMode === 'rules';
  const face = (ref.card.card_faces || [])[0] || {};
  const illustrator = ref.card.artist || face.artist, image = (ref.card.image_uris || face.image_uris || {}).small;
  return `<div class="insp-header">
      <div class="insp-title-block">
        <h2 class="insp-title">${final.name !== base.name ? `<span class="state-new">${escapeHtml(final.name)}</span>` : escapeHtml(final.name)}</h2>
        ${illustrator ? `<div class="insp-illustrator">Illus. ${escapeHtml(illustrator)}</div>` : ''}
      </div>
      ${image ? `<img src="${escapeAttr(image)}" class="insp-thumb" alt="">` : ''}
    </div>
    <div class="insp-section insp-final">
      <div class="insp-section-head insp-section-head-row">
        <h3>Final Computed State</h3>
        <span class="insp-head-actions">${_renderHighlightToggleBtn()}</span>
      </div>
      <div class="insp-section-body">
        ${renderStateBlock(final, isRulesMode, final.name, base, true, isPhoneLayout() ? _fireButtons(ref.key) : null)}
        ${final.types.includes('Creature') ? `<div class="insp-final-pt">${_finalPtHtml(final, base)}</div>` : ''}
      </div>
    </div>` + _layerSectionsHtml(result, isRulesMode);
}

/* How many effects reach the card in a layer; the mouse shows whose they are. */
function _layerTagHtml(hasChanges, applies, layers) {
  if (!hasChanges && !applies) return '';
  return `<span class="layer-tag changed" title="${escapeAttr(`${hasChanges ? 'Modified' : 'Applied'} by ${_layerSources(layers).join(', ')}`)}">${_effectCount(layers)}</span>`;
}

/* The sentence of an effect, with the words that make this layer's change marked in it (causeSpans, cards-words.js). */
function _causeHtml(text, effects) {
  let html = '', at = 0;
  for (const [from, to] of causeSpans(text, effects)) {
    html += `${escapeHtml(text.slice(at, from))}<mark class="layer-cause">${escapeHtml(text.slice(from, to))}</mark>`;
    at = to;
  }
  return html + escapeHtml(text.slice(at));
}

const _abilityList = (text) => (text.match(/(?:"[^"]*"|(?!; )[\s\S])+/g) || []).map(t => t.replace(/^; /, '').trim()).filter(Boolean);
const _LISTED = /^(.*\babilities): \[([\s\S]*)\]$/;
/* The changes of one effect to say: an ability it takes away and gives back at once ("has indestructible, and it loses all other abilities") is no change. */
function _changesToSay(changes) {
  const of = (how) => _abilityList((changes.map(c => _LISTED.exec(c)).find(m => m && m[1] === how) || [])[2] || '');
  const given = of('Granted abilities'), both = of('Removed abilities').filter(a => given.includes(a));
  if (!both.length) return changes;
  const out = changes.flatMap(c => {
    const m = _LISTED.exec(c);
    if (!m || !/^(?:Granted|Removed) abilities$/.test(m[1])) return [c];
    const left = _abilityList(m[2]).filter(a => !both.includes(a));
    return left.length ? [`${m[1]}: [${left.join('; ')}]`] : [];
  });
  return out.length ? out : changes;
}

/* What an effect did to the card: what was done in color (given green, taken away red), then what it was done to. Several abilities have a line each. */
function _changeHtml(said) {
  const text = said.replace(/^(Set|Added) color (?:to )?"?([WUBRG](?:, [WUBRG])*)"?/, (m, how, list) => `${how} color ${how === 'Set' ? 'to ' : ''}[${list.split(', ').map(c => capitalizeFirst(_COLOR_NAMES[c])).join(', ')}]`)
    .replace(/\(was ([WUBRG](?:, [WUBRG])*)\)$/, (m, list) => `(was ${list.split(', ').map(c => capitalizeFirst(_COLOR_NAMES[c])).join(', ')})`);
  const kind = /^(?:Kept|\(|Not suspected|Top card)|no P\/T effect/.test(text) ? 'same'
    : /^(?:Rule 305\.7: )?(?:Removed|Lost|Can't|Is only)\b|" not added: |: not a creature|by [^\u2192]*-[1-9]/i.test(text) ? 'lost' : 'gained';
  const line = (did, what) => `<span class="change-did">${escapeHtml(did)}</span>${what}`;
  let html;
  const list = _LISTED.exec(text), one = /^((?:Added|Removed) ability|(?:Gained|Lost) trait) "([\s\S]*)"((?: \([^"]*\))?)$/.exec(text);
  if (list) {
    html = line(list[1].replace(' specific', ''), _abilityList(list[2]).map(t => `<div class="change-what">${escapeHtml(capitalizeFirst(t))}</div>`).join(''));
  } else if (one) html = line(one[1], ` <span class="change-what">${escapeHtml(one[2])}</span>${one[3] ? `<span class="change-was">${escapeHtml(one[3])}</span>` : ''}`);
  else {
    // (What it was before is said quietly; a name, a list and a power and toughness stand out.)
    const [, now, was] = /^([\s\S]*?)( \(was [\s\S]*\))?$/.exec(text), plain = (t) => t.replace(/\[([^\]]*)\]/g, (m, x) => x || 'none').replace(/"([^"]*)"/g, '$1');
    const parts = now.split(/("[^"]*"|\[[^\]]*\]|[+-]?\d+\/[+-]?\d+)/);
    html = line(parts[0].trimEnd(), parts.slice(1).map((t, i) => i % 2 ? escapeHtml(t) : `${i ? '' : ' '}<span class="change-what">${escapeHtml(plain(t))}</span>`).join('')
      + (was ? `<span class="change-was">${escapeHtml(plain(was))}</span>` : ''));
  }
  return { kind, html };
}

function renderLayerBody(layer, isRulesMode, cardName, baseState, permId) {
  let html = '';
  const isRelevant = a => a.changes.length > 0 || a.appliedToInspected || a.reason.includes('lost its abilities');
  const sourceLabel = _logSourceName;

  if (layer.orderLog.length) {
    // Only orderLog entries that mention a source affecting the selected card: both its name and
    // its display name (source + label, "Dralnu's Crusade A"), as dependency entries use the latter.
    const relevantSources = new Set(layer.applicationLog.filter(isRelevant).flatMap(a => [a.source, sourceLabel(a)]));
    const displayLog = _orderShowAll ? layer.orderLog : layer.orderLog.filter(l =>
      /^No dependencies|^Fallback|^All effects|^Dependency loop/i.test(l)
        || [...relevantSources].some(s => l.includes(`"${s}"`)));
    if (displayLog.length) {
      let orderHtml = '';
      let appliedCount = 0, before = '';
      for (const l of displayLog) {
        const isApplied = /^Applied "/i.test(l) || /^Skipped "/i.test(l);
        if (isApplied && l === before) continue;   // (the next keyword of the same effect)
        before = l;
        const isDep = /^Dependency/i.test(l);
        const isLoop = /^Dependency loop/i.test(l);
        if (isApplied) appliedCount++;
        const reason = layer.orderLogReasons && layer.orderLogReasons[l];
        const btn = reason
          ? ` <button class="dep-reason-btn" onclick="showDepReasonPopup(this)" data-reason="${escapeAttr(reason)}" data-is-loop="${isLoop}" title="${isLoop ? 'Why is this a dependency loop?' : 'Why is this a dependency?'}">?</button>`
          : '';
        const lineClass = isDep ? ' layer-order-dep' : '';
        const numHtml = isApplied ? `<span class="layer-order-num">${appliedCount}.</span>` : '';
        orderHtml += `<div class="layer-order-line${lineClass}">${numHtml}${escapeHtml(capitalizeFirst(_replaceThisCard(l, cardName)))}${btn}</div>`;
      }
      html += `<div class="layer-order">
        <div class="layer-order-title-row">
          <div class="layer-order-title">${isRulesMode ? 'Effect Ordering (CR 613.8):' : 'How effects are ordered:'}</div>
          <button class="layer-order-toggle" onclick="toggleOrderShowAll()">${_orderShowAll ? 'This card only' : 'Show all'}</button>
        </div>
        ${orderHtml}
      </div>`;
    }
  }

  if (layer.applicationLog.length) {
    // "Show all" lists every entry; otherwise only effects that affected the inspected permanent
    const logEntries = _orderShowAll ? layer.applicationLog : layer.applicationLog.filter(isRelevant);
    if (!logEntries.length) {
      html += `<div class="layer-note">${isRulesMode
        ? 'No applicable effects target this permanent in this layer.'
        : 'No effects affect this permanent in this layer.'}</div>`;
    } else {
    html += `<div class="layer-app-log">`;
    const effects = [...new Set(logEntries.map(_effectKey))];
    const states = Battlefield.getAllFinalStates();
    const changed = new Set(logEntries.filter(a => a.changes.length).map(_effectKey));
    // The card's own sentence, once for all it does here; what no sentence says (a counter, an attachment) in the site's words.
    const reasonOf = (entry) => {
      const words = entry.effect && effectWords(entry.effect, states);
      const of = entry.effect ? entry.source.replace(/ \((?:trigger|activated|chapter \w+)\)$/, '') || cardName : cardName;
      return words ? _replaceThisCard(words, of) : _replaceYouControl(_replaceThisCard(entry.reason.split(/\.? Applies to: /)[0], of), entry.sourceId);
    };
    const reasons = new Map(logEntries.map(entry => [entry, reasonOf(entry)]));
    let last = -1, said = '';
    for (const entry of logEntries) {
      const at = effects.indexOf(_effectKey(entry)), more = at === last;   // (more of the effect just above: under its name)
      last = at;
      const isOther = !isRelevant(entry);
      const reason = reasons.get(entry), sameWords = logEntries.filter(a => a.effect && _effectKey(a) === _effectKey(entry) && reasons.get(a) === reason).map(a => a.effect);
      const again = more && reason === said;
      said = reason;
      html += `<div class="layer-app-entry${isOther ? ' layer-app-entry-other' : ''}${more ? ' layer-app-more' : ''}">
        ${more ? '' : `<div class="layer-app-source">
          <span class="layer-app-num">${at + 1}.</span>
          <strong>${escapeHtml(sourceLabel(entry))}</strong>
          <span class="layer-app-ts">ts:${entry.timestamp}</span>${entry.isCDA ? _cdaTagHtml(isRulesMode) : ''}
        </div>`}
        ${again ? '' : `<div class="layer-app-reason">${_causeHtml(capitalizeFirst(isRulesMode ? reason : simplifyReason(reason)), sameWords)}</div>`}
        ${entry.changes.length ? _changesToSay(entry.changes).map(c => {
          const isSubtypeLoss = /associated with lost type/i.test(c);
          const ruleBtn = isSubtypeLoss
            ? ` <button class="dep-reason-btn" onclick="showDepReasonPopup(this)" data-reason="${escapeAttr(isRulesMode ? 'CR 205.1a: When a permanent loses a card type, it also loses all subtypes associated with that type.' : 'When a permanent loses a card type, it also loses all the subtypes of that type.')}" data-title="Why did this subtype disappear?" title="Why did this subtype disappear?">?</button>`
            : /^"[^]*" not added: (?:can't|couldn't) have that ability/.test(c)
            ? ` <button class="dep-reason-btn" onclick="showDepReasonPopup(this)" data-reason="${escapeAttr((isRulesMode ? 'CR 113.11: ' : '') + "No effect or keyword counter can add an ability to something that can't have it, whichever came first. The other parts of the effect still apply." +
                (/couldn't have/.test(c) ? " A spell or ability that resolved while it couldn't have the ability never adds it, even later." : ''))}" data-title="Why was this ability not added?" title="Why was this ability not added?">?</button>`
            : '';
          const { kind, html: what } = _changeHtml(capitalizeFirst(_changeSaid(_replaceThisCard(c, cardName), entry.sourceId, permId)));
          return `<div class="layer-app-change change-${kind}">${what}${ruleBtn}</div>`;
        }).join('') :
          again || (!isOther && changed.has(_effectKey(entry))) ? '' : `<div class="layer-app-change dim">${entry.nobody ? '(Applies to nothing)' : isOther ? '(Applied to other permanents)' : '(No change)'}</div>`}
      </div>`;
    }
    html += `</div>`;
    } // end logEntries check
  } else {
    html += `<div class="layer-note">${isRulesMode
      ? 'No applicable continuous effects in this layer and sublayer.'
      : 'No effects apply in this layer.'}</div>`;
  }

  html += `<div class="layer-state-after">
    <div class="layer-state-after-title">State after Layer ${layer.id}:</div>
    ${renderStateBlock(layer.stateAfter, isRulesMode, cardName, baseState)}
  </div>`;

  return html;
}

/* Rewrite text except a quote inside a quoted ability: in Urza's Saga's token with 'This token gets
   +1/+1 for each artifact you control.' the inner quote is the token's own, so "this token" and "you"
   are not the card's name or controller. An inner quote opens after a space or bracket and closes
   before a space, punctuation or the outer quote, so "Urza's" is not one. `spares(before)`: true for a quote left as it is altogether. */
function _rewriteOutsideNestedQuotes(text, rewrite, spares) {
  const kept = [];
  const masked = text.replace(/"[^"]*"/g, (outer, at) => spares && spares(text.slice(0, at)) ? '\u0000' + (kept.push(outer) - 1) + '\u0000' : outer.replace(/(^|[\s(])'(.+?)'(?=[\s.,;:)"]|$)/g,
    (m, pre) => { kept.push(m.slice(pre.length)); return pre + '\u0000' + (kept.length - 1) + '\u0000'; }));
  return rewrite(masked).replace(/\u0000(\d+)\u0000/g, (_, i) => kept[+i]);
}

function _replaceThisCard(text, cardName) {
  if (!cardName || !text) return text;
  return _rewriteOutsideNestedQuotes(text, t => t.replace(/\bthis (?:card|token)\b/gi, cardName));
}

/* Does a quoted ability go to something of the one the sentence speaks to? "You" in it is whoever controls the object that has it (CR 109.5):
   the same player where that is this card (`own`: its name), what "you control", a token created or an emblem "you get"; anybody
   for "All creatures have", "enchanted creature has", "target opponent gets an emblem with". `before`: the text up to the quote. */
function _quoteIsYours(before, own) {
  const names = own ? [own.split(' // ')[0], own.split(/,| the | of /)[0]].filter(n => n.length > 2).map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : [];
  const self = new RegExp(`\\b(?:this [a-z]+${names.map(n => '|' + n).join('')})(?![a-z])`, 'i');
  const said = before.replace(/"[^"]*"/g, '').split(/[.:\n\u2022\u2014|]/).pop();
  // The last verb that has a subject of its own: "this creature gets +1/+1 and has" is this creature's.
  const verbs = [...said.matchAll(/(^|, |\band |\bthen |\bexcept |\bmay have )([^,]*?)\b(?:perpetually )?(gains?|has|have|gets?|becomes?|is|are|it's|can't|enters?|creates?)\b/gi)];
  for (const v of verbs.reverse()) {
    const subject = v[2].trim().replace(/^(?:(?:and|then|except|instead)\b ?)+/i, '');
    if (/^creates?$/i.test(v[3]) && !subject) return true;
    if (!subject && !/^it's$/i.test(v[3])) continue;
    if (/^it$/i.test(subject) || /^it's$/i.test(v[3])) return /(?:^|, |\bthen )create /i.test(said.trim()) || self.test(said) && !/\b(?:target|another|other|that)\b/i.test(said);
    return /^you$|\byou control\b|\byour (?:hand|graveyard|library|commander)/i.test(subject) || new RegExp('^(?:until end of turn |as long as [^,]*)?' + self.source + '$', 'i').test(subject);
  }
  return false;
}

function _replaceYouForPlayer(text, playerId, own) {
  if (!text || !playerId) return text;
  const name = Battlefield.getPlayerName(playerId);
  if (!name) return text;
  return _rewriteOutsideNestedQuotes(text, t => _saidOfPlayer(t, name), before => !_quoteIsYours(before, own));
}

/* A line saying what an effect did to the card shown: the ability it gained or lost is its own, so "you" there is its controller. */
function _changeSaid(change, sourceId, permId) {
  if (!/^(?:(?:Added|Removed) ability "|"[^]*" not added: )/.test(change)) return _replaceYouControl(change, sourceId);
  const fs = Battlefield.getAllFinalStates().get(permId), name = Battlefield.getPlayerName(fs && fs.controller);
  return name ? _rewriteOutsideNestedQuotes(change, t => _saidOfPlayer(t, name)) : change;
}

function _replaceYouControl(text, sourceId) {
  if (!text || !sourceId) return text;
  const perm = Battlefield.getPermById(sourceId);
  const ctrl = perm ? (perm.controller || perm.owner || 'player_0') : null;
  return _replaceYouForPlayer(text, ctrl, perm && perm.name);
}

/* Identical lines grouped together, in order of first occurrence. */
function _groupAbilityLines(lines) {
  const firstIndex = new Map();
  for (let i = 0; i < lines.length; i++) if (!firstIndex.has(lines[i])) firstIndex.set(lines[i], i);
  return [...lines].sort((a, b) => firstIndex.get(a) - firstIndex.get(b));
}

/* The Types row of renderStateBlock as HTML. With state.isAllCreatureTypes (or land types) the
   subtypes are one clickable "All Creature Types[ except X]" chip, other subtypes plain text. */
function _buildTypeLineHtml(state, baseState, highlight) {
  const allSubs = state.subtypes || [];
  // Token-level highlight: a type/subtype word absent from the base state goes red
  const baseLeftSet = highlight ? new Set([...(baseState.supertypes || []), ...(baseState.types || [])]) : null;
  const baseSubSet = highlight ? new Set(baseState.subtypes || []) : null;
  const _wrapTok = (tok, set) => (highlight && set && !set.has(tok))
    ? `<span class="state-new">${escapeHtml(tok)}</span>` : escapeHtml(tok);
  const left = [...state.supertypes, ...state.types].map(t => _wrapTok(t, baseLeftSet)).join(' ');
  const landCatalogReady = TypeCatalog.landTypes && TypeCatalog.landTypes.size > 0;

  if (state.isAllCreatureTypes || (state.isAllLandTypes && landCatalogReady)) {
    const chips = [];
    const chipSubtypeSet = new Set();
    // One "All <Kind> Types[ except X]" chip: every subtype of `every` is in the chip
    const addChip = (kind, every, baseIsAll) => {
      const subs = allSubs.filter(s => every.has(s)).sort();
      const excluded = [...every].filter(t => !subs.includes(t)).sort();
      subs.forEach(s => chipSubtypeSet.add(s));
      let chipLabel;
      if (excluded.length === 0) chipLabel = `All ${kind} Types`;
      else if (excluded.length <= 3) chipLabel = `All ${kind} Types except ${excluded.join(', ')}`;
      else chipLabel = `All ${kind} Types except ${excluded.length} types`;
      chips.push(`<span role="button" tabindex="0" class="bf-card-alltypes-chip${highlight && !baseIsAll ? ' state-new' : ''}" `
        + `onclick="event.stopPropagation(); openAllTypesPopup('${kind.toLowerCase()}', this.dataset.subs, this.dataset.excluded)" `
        + `data-subs="${escapeAttr(subs.join('|'))}" data-excluded="${escapeAttr(excluded.join('|'))}" `
        + `title="Click to see every ${kind.toLowerCase()} type currently in effect">${escapeHtml(chipLabel)}</span>`);
    };
    if (state.isAllCreatureTypes) addChip('Creature', TypeCatalog.everyCreatureType(), baseState?.isAllCreatureTypes);
    if (state.isAllLandTypes && landCatalogReady) addChip('Land', TypeCatalog.officialSubtypes.land, baseState?.isAllLandTypes);

    const otherSubs = allSubs.filter(s => !chipSubtypeSet.has(s));
    const otherText = otherSubs.length ? ' ' + otherSubs.map(s => _wrapTok(s, baseSubSet)).join(' ') : '';
    // `left` is already escaped HTML (token-level highlight applied above).
    return left + (chips.length || otherSubs.length ? '  —  ' + chips.join(' ') + otherText : '');
  }

  // Default: plain-text type line. `left` is already escaped HTML.
  const sub = allSubs.length ? '  —  ' + allSubs.map(s => _wrapTok(s, baseSubSet)).join(' ') : '';
  return left + sub;
}

/* "Has all names of nonlegendary creature cards in addition to its name" (Spy Kit): a chip after
   the name. Its pop-up lists the cards of that quality whose names the site has seen (_knownCardNames). */
function _allNamesQualityLabel(q) {
  const words = typeof q === 'string' ? q.split(/\s+/).filter(Boolean) : [];
  return ['All', ...words.map(w => w.charAt(0).toUpperCase() + w.slice(1)), 'Card Names'].join(' ');
}
function _allNamesChipHtml(state, baseState) {
  if (!state || !state.allNames) return '';
  const isNew = !(baseState && baseState.allNames);
  return `<span class="insp-split-full-name"> and </span>`
    + `<span role="button" tabindex="0" class="bf-card-alltypes-chip insp-allnames-chip${isNew ? ' state-new' : ''}" `
    + `onclick="event.stopPropagation(); openAllNamesPopup(this.dataset.quality)" `
    + `data-quality="${escapeAttr(typeof state.allNames === 'string' ? state.allNames : '')}" `
    + `title="Click to see the names it has">${escapeHtml(_allNamesQualityLabel(state.allNames))}</span>`;
}
/* The pop-up overlay shared by the all-types and all-names lists, created once and shown. */
function _allTypesOverlay() {
  let overlay = document.getElementById('all-creature-types-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'all-creature-types-overlay';
    overlay.className = 'modal-overlay';
    document.body.appendChild(overlay);
  }
  overlay.onclick = (e) => { if (e.target === overlay) overlay.style.display = 'none'; };
  overlay.style.display = 'flex';
  return overlay;
}

function openAllNamesPopup(quality) {
  const q = quality || true;
  const names = [...new Set([..._knownCardNames.keys()].filter(n => _isCardNameOfQuality(n, q)))];
  // The registry keeps names in lower case; show each as the card spells it.
  const spelled = new Map();
  for (const p of Battlefield.permanents || []) {
    const d = p.scryfallData;
    for (const n of [d && d.name, ...((d && d.card_faces) || []).map(f => f.name)]) if (n) spelled.set(n.toLowerCase().replace(/\u2019/g, "'"), n);
  }
  const shown = names.map(n => spelled.get(n) || n.replace(/(^|[\s-])([a-z])/g, (m, a, b) => a + b.toUpperCase())).sort();
  const overlay = _allTypesOverlay();
  const grid = shown.length
    ? `<div class="all-types-grid">${shown.map(s => `<span class="all-types-item">${escapeHtml(s)}</span>`).join('')}</div>`
    : '<div class="dim">(none)</div>';
  overlay.innerHTML = `
    <div class="modal ability-popup all-types-popup">
      <div class="modal-header">
        <h3>${escapeHtml(_allNamesQualityLabel(quality))}</h3>
        <button class="modal-close" aria-label="Close" onclick="document.getElementById('all-creature-types-overlay').style.display='none'">${uiIcon('close')}</button>
      </div>
      <div class="modal-body">
        <div class="modal-section-title">Cards seen so far (${shown.length})</div>
        ${grid}
      </div>
    </div>`;
}

// The lists are joined by "|": a silver-bordered type has commas in it (B.F.M.).
function openAllTypesPopup(kind, subsList, excludedList) {
  const subs = (subsList || '').split('|').filter(Boolean);
  const excluded = (excludedList || '').split('|').filter(Boolean);
  const overlay = _allTypesOverlay();
  const label = kind === 'land' ? 'Land' : 'Creature';
  const header = excluded.length === 0
    ? `All ${label} Types (${subs.length})`
    : `All ${label} Types except ${excluded.length === 1 ? excluded[0] : excluded.length + ' types'} (${subs.length} of ${subs.length + excluded.length})`;
  const grid = (list, cls = '') => `<div class="all-types-grid${cls}">${list.map(s => `<span class="all-types-item">${escapeHtml(s)}</span>`).join('')}</div>`;
  let subsHtml = subs.length ? grid(subs) : '<div class="dim">(none)</div>';
  // CR 205.3m's creature types are black-bordered, all others silver-bordered (counted only with "Silver border" on)
  const silverSet = kind === 'creature' && TypeCatalog.silverTypes();
  if (silverSet?.size) {
    const black = subs.filter(s => !silverSet.has(s));
    const silver = subs.filter(s => silverSet.has(s));
    const on = !!Battlefield.silverBorder;
    subsHtml = `<div class="modal-section-title">Black-bordered (${black.length})</div>`
      + (black.length ? grid(black) : '<div class="dim">(none)</div>')
      + (on
        ? `<div class="modal-section-title" style="margin-top:12px;">Silver-bordered (${silver.length})</div>`
          + (silver.length ? grid(silver) : '<div class="dim">(none)</div>')
        : `<div class="modal-section-title" style="margin-top:12px;">Silver-bordered (off)</div>`
          + grid([...silverSet].sort(), ' all-types-grid-off'));
  }
  const excludedHtml = excluded.length
    ? `<div class="modal-section-title" style="margin-top:12px;">Excluded</div>`
      + `<div class="all-types-grid all-types-grid-excluded">${excluded.map(s => `<span class="all-types-item all-types-item-excluded">${escapeHtml(s)}</span>`).join('')}</div>`
    : '';
  overlay.innerHTML = `
    <div class="modal ability-popup all-types-popup">
      <div class="modal-header">
        <h3>${escapeHtml(header)}</h3>
        <button class="modal-close" aria-label="Close" onclick="document.getElementById('all-creature-types-overlay').style.display='none'">${uiIcon('close')}</button>
      </div>
      <div class="modal-body">
        ${subsHtml}
        ${excludedHtml}
      </div>
    </div>`;
}

/* The derived "Traits" chips of a state (Token, Nonbasic, Modified, custom traits); the highlight diffs them against the base's. */
function _displayTraits(state) {
  const traits = [];
  if (state.isToken) traits.push('Token');
  if (state.types.includes('Land') && !state.supertypes.includes('Basic')) traits.push('Nonbasic');
  // Custom traits (goaded, suspected, ...)
  for (const t of state.traits || []) if (!traits.includes(t)) traits.push(t);
  // Modified: a creature that is enchanted, equipped, or has any counter (CR 701.52)
  const hasCounter = Object.values(state.counters || {}).some(v => v > 0);
  if (state.types?.includes('Creature')
      && (hasCounter || (state.traits || []).includes('Enchanted') || (state.traits || []).includes('Equipped'))) traits.push('Modified');
  return traits;
}

/* Corner P/T of the Final-state blocks; a number differing from the base state is marked. */
function _finalPtHtml(state, baseState) {
  const hl = !!baseState;
  const wrap = (chg, v) => chg
    ? `<span class="state-new">${escapeHtml(String(v))}</span>` : escapeHtml(String(v));
  return `${wrap(hl && String(state.power) !== String(baseState.power), state.power)} / `
    + `${wrap(hl && String(state.toughness) !== String(baseState.toughness), state.toughness)}`;
}

/* The CDA label (CR 604.3) on an Abilities line (state.cdaAbilities) and a layer entry (entry.isCDA). */
function _cdaTagHtml(isRulesMode) {
  const title = isRulesMode
    ? 'Characteristic-defining ability (CR 604.3): It defines the object\'s own color, subtypes, or power and toughness. It functions in all zones (CR 604.3) and applies before other effects in its layer (CR 613.3).'
    : 'Characteristic-defining ability: It defines the card\'s own colour, creature types, or power and toughness. It works wherever the card is, and it applies before the other effects in its layer.';
  return ` <abbr class="cda-tag" title="${escapeAttr(title)}">(CDA)</abbr>`;
}

/* The mana value, with the cost it comes from (drawSymbols draws it): 0 for a land (CR 202.3a), the number alone where there is no cost. */
function _manaValueHtml(o) {
  return `${o.manaValue || 0}${o.manaCost ? ' (' + escapeHtml(o.manaCost) + ')' : ''}`;
}

/* `fires` (_fireButtons): the buttons of its abilities. */
function renderStateBlock(state, isRulesMode, cardName, baseState, omitPtRow, fires) {
  const _withFire = (ab, html) => { const btn = fires ? fires.of(ab, html, _repAb) : ''; return btn ? { cls: ' has-fire', html: btn } : { cls: '', html }; };
  const _rcName = cardName || state.name;
  const _repAb = (ab) => _replaceThisCard(_replaceYouForPlayer(ab, state.controller), _rcName);
  // Marked only in a computed (non-base) state
  const highlight = !!baseState && baseState !== state;
  const _hl = (changed, inner) => (highlight && changed) ? `<span class="state-new">${inner}</span>` : inner;
  const typeLineHtml = _buildTypeLineHtml(state, baseState, highlight);
  const colorDisplay = state.colors.length ? state.colors.map(c => capitalizeFirst(Object.keys(COLOR_NAMES).find(n => COLOR_NAMES[n] === c) || c)).join(', ') : 'Colorless';
  const traits = _displayTraits(state);
  const baseTraitSet = highlight ? new Set(_displayTraits(baseState)) : null;
  // Base ability strings (raw, pre-substitution), for ability-level highlighting
  const baseAbSet = highlight
    ? new Set([...(baseState.abilities || []), ...(baseState.allPrintedAbilities || [])])
    : null;
  // Base abilities with the same substitution, tokenized: a text-changed ability is diffed word for word
  const baseAbDisp = highlight
    ? [...new Set([...(baseState.abilities || []), ...(baseState.allPrintedAbilities || [])])]
        .map(b => _tokenizeForDiff(_repAb(b)))
    : null;
  // One ability line as { html, cls }: unchanged -> plain; text-changed -> only the changed words in
  // .state-new; genuinely new -> plain text + .state-ability-new (whole line red)
  const _cdaSet = new Set(state.cdaAbilities || []);
  const _cdaTag = (ab) => _cdaSet.has(ab) ? _cdaTagHtml(isRulesMode) : '';
  const _abRender = (ab) => {
    const disp = _repAb(ab);
    if (!highlight || (baseAbSet?.has(ab))) return { html: escapeHtml(disp), cls: '' };
    const toks = _tokenizeForDiff(disp);
    const isWord = (t) => /[A-Za-z0-9']/.test(t);
    const wordTotal = toks.filter(isWord).length;
    let best = null, bestMatch = -1;
    for (const bt of (baseAbDisp || [])) {
      if (bt.length !== toks.length) continue;
      let m = 0;
      for (let i = 0; i < toks.length; i++) if (toks[i] === bt[i] && isWord(toks[i])) m++;
      if (m > bestMatch) { bestMatch = m; best = bt; }
    }
    // A same-length origin sharing more than half its words is a text-changed variant.
    if (best && bestMatch >= wordTotal / 2 && bestMatch < wordTotal) {
      const html = toks.map((t, i) => (isWord(t) && t !== best[i]) ? `<span class="state-new">${escapeHtml(t)}</span>` : escapeHtml(t)).join('');
      return { html, cls: '' };
    }
    if (best && bestMatch === wordTotal) return { html: escapeHtml(disp), cls: '' };
    return { html: escapeHtml(disp), cls: ' state-ability-new' };
  };

  const counterEntries = Object.entries(state.counters || {}).filter(([,v]) => v > 0);
  const baseCounters = highlight ? (baseState.counters || {}) : null;
  const counterHtml = counterEntries.length
    ? `<div class="state-row"><span class="state-label">Counters:</span> <span class="state-traits">${counterEntries.map(([t,c]) => _hl(baseCounters && (baseCounters[t] || 0) !== c, c + 'x ' + escapeHtml(t))).join(', ')}</span></div>`
    : '';

  // (None left of those it had is a change like any other.)
  const noAbilities = _hl(baseState && ((baseState.abilities || []).length || (baseState.allPrintedAbilities || []).length), '(none)');
  const noneHtml = noAbilities === '(none)' ? '<span class="dim">(none)</span>' : noAbilities;

  // Abilities: active ones normally; dimmed when a saga chapter's lore, a class level, a leveler bracket,
  // a station threshold or a condition is not reached. Printed ones show only while in state.abilities.
  // What it has gained stands among its own lines where a card prints it, as on the card (cards-textbox.js).
  let abilitiesHtml;
  const inOrder = (texts, htmls) => state.allPrintedAbilities ? textBoxOrder(texts, state.allPrintedAbilities, state).map(i => htmls[i]) : htmls;
  const loreCount = (state.counters && state.counters['lore']) || 0;
  const sagaThresholds = state.sagaChapterThresholds;
  const classThresholds = state.classLevelThresholds;
  const classLevel = state.classLevel || 1;
  const levelerData = state.levelerData;
  const levelCount = (state.counters && state.counters['level']) || 0;
  const spacecraftData = state.spacecraftData;
  const chargeCount = (state.counters && state.counters['charge']) || 0;
  const sideData = state.sideData;
  if (state.allPrintedAbilities && (state.conditionalAbilityIndices || sagaThresholds || classThresholds || levelerData || spacecraftData || sideData)) {
    const lines = [], texts = [];
    const line = (ab, cls, title) => {
      texts.push(ab);
      const f = _withFire(ab, escapeHtml(_repAb(ab)) + _cdaTag(ab));
      lines.push(`<div class="state-ability-line${cls ? ' ' + cls : ''}${f.cls}"${title ? ` title="${title}"` : ''}>${f.html}</div>`);
    };
    const lit = (on, ab, title) => line(ab, on ? 'state-ability-saga-active' : 'state-ability-saga-inactive', title);
    for (let i = 0; i < state.allPrintedAbilities.length; i++) {
      const ab = state.allPrintedAbilities[i];
      if (levelerData?.abilityIndexToBracket && levelerData.abilityIndexToBracket.has(i)) {
        // Leveler ability: active while the level counter is in this bracket's range
        const bracket = levelerData.brackets[levelerData.abilityIndexToBracket.get(i)];
        if (bracket) {
          const isLevelUpLine = (i === levelerData.levelUpLineIndex);
          const inRange = isLevelUpLine || (levelCount >= bracket.min && levelCount <= bracket.max);
          const range = `Level ${bracket.min}${bracket.max === Infinity ? '+' : '-' + bracket.max}`;
          lit(inRange, ab, inRange
            ? (isLevelUpLine ? 'Level up ability (always active)' : `${range} (active, ${levelCount} level counters)`)
            : `${range} (inactive, ${levelCount} level counters)`);
        } else line(ab);
      } else if (classThresholds?.has(i)) {
        const threshold = classThresholds.get(i);
        lit(classLevel >= threshold, ab, classLevel >= threshold ? `Level ${threshold} ability (active)`
          : `Level ${threshold} ability (needs level ${threshold}, currently ${classLevel})`);
      } else if (spacecraftData?.abilityIndexToBracket && spacecraftData.abilityIndexToBracket.has(i)) {
        // Spacecraft station ability: active with charge counters >= threshold (-1: the Station keyword line)
        const minCharge = spacecraftData.abilityIndexToBracket.get(i);
        if (minCharge === -1) lit(true, ab, 'Station keyword (always active)');
        else if (chargeCount >= minCharge) lit(true, ab, `Station ${minCharge}+ (active, ${chargeCount} charge counters)`);
        else lit(false, ab, `Station ${minCharge}+ (inactive, needs ${minCharge} charge counters, currently ${chargeCount})`);
      } else if (sideData?.lines.has(i)) {
        const word = escapeAttr(sideData.lines.get(i)), on = sideData.lines.get(i) === state.chosenSide;
        lit(on, ab, on ? `${word} was chosen` : `${word} was not chosen`);
      } else if (state.conditionalAbilityIndices?.has(i)) {
        if (!state.allAbilitiesRemoved) {
          if (state.conditionalAbilitiesMet?.has(i)) line(ab, 'state-ability-conditional-active', 'Conditional (condition met)');
          else line(ab, 'state-ability-conditional', 'Conditional (inactive — condition not met)');
        }
      } else if (sagaThresholds?.has(i)) {
        const threshold = sagaThresholds.get(i), its = _chapterNumbersOf(ab).filter(n => n <= loreCount);
        if (its.length && its.every(n => Battlefield.chapterMissed(state.permId, n))) lit(false, ab, 'Chapter skipped');
        else lit(loreCount >= threshold, ab, loreCount >= threshold ? `Chapter active (lore \u2265 ${threshold})`
          : `Chapter inactive (needs lore \u2265 ${threshold}, currently ${loreCount})`);
      } else if (state.abilities.includes(ab)) {
        // Non-conditional printed abilities show only while still in state.abilities
        line(ab);
      }
    }
    // Also add any abilities in state.abilities that aren't in allPrintedAbilities (e.g. from effects)
    for (const ab of state.abilities) {
      if (!state.allPrintedAbilities.includes(ab)) {
        const r = _abRender(ab), f = _withFire(ab, r.html + _cdaTag(ab));
        texts.push(ab);
        lines.push(`<div class="state-ability-line${r.cls}${f.cls}">${f.html}</div>`);
      }
    }
    const ordered = inOrder(texts, lines);
    abilitiesHtml = lines.length > 0 ? _groupAbilityLines(fires ? _joinFireLines(ordered) : ordered).join('') : noneHtml;
  } else {
    abilitiesHtml = state.abilities.length
      ? _groupAbilityLines((fires ? _joinFireLines : (l) => l)(inOrder(state.abilities, state.abilities.map(a => {
          const r = _abRender(a), f = _withFire(a, r.html + _cdaTag(a));
          return `<div class="state-ability-line${r.cls}${f.cls}">${f.html}</div>`;
        })))).join('')
      : noneHtml;
  }

  // (One that is on none of the lines: a delayed trigger of a Saga.)
  if (fires) abilitiesHtml += fires.rest(_repAb).join('');

  // (A land that has just become a creature has no power or toughness before layer 7.)
  const ptHtml = (state.types.includes('Creature') && !omitPtRow && state.power != null)
    ? `<div class="state-row"><span class="state-label">P/T:</span> <span class="state-pt">${_hl(highlight && String(state.power) !== String(baseState.power), escapeHtml(String(state.power)))}/${_hl(highlight && String(state.toughness) !== String(baseState.toughness), escapeHtml(String(state.toughness)))}</span></div>`
    : '';
  const traitsHtml = traits.length
    ? `<div class="state-row"><span class="state-label">Traits:</span> <span class="state-traits">${traits.map(t => _hl(baseTraitSet && !baseTraitSet.has(t), escapeHtml(t))).join(', ')}</span></div>`
    : '';

  return `<div class="state-block">
    <div class="state-row${highlight && state.name === baseState.name ? ' state-name-same' : ''}"><span class="state-label">Name:</span> <span>${_hl(highlight && state.name !== baseState.name, escapeHtml(state.name || '(none)'))}</span></div>
    <div class="state-row"><span class="state-label">Mana value:</span> <span>${_hl(highlight && _manaValueHtml(state) !== _manaValueHtml(baseState), _manaValueHtml(state))}</span></div>
    <div class="state-row"><span class="state-label">Types:</span> <span>${typeLineHtml || '(none)'}</span></div>
    <div class="state-row"><span class="state-label">Color:</span> <span>${_hl(highlight && state.colors.join(',') !== baseState.colors.join(','), escapeHtml(colorDisplay))}</span></div>
    ${ptHtml}
    ${traitsHtml}
    ${counterHtml}
    <div class="state-row state-row-abilities"><span class="state-label">Abilities:</span> <div class="state-abilities">${abilitiesHtml}</div></div>
  </div>`;
}

/* ---- Stack spell inspector ---- */

