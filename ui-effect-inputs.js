/* Re-evaluate and redraw after an input changed the board. */
function _evalAndRender() {
  Battlefield.evaluate();
  renderAll();
}

/* The "Choose…" dropdown row shared by the land type, colour, card type and abilities inputs. */
function _pickSelectRow(label, title, setter, permId, options) {
  return `<div class="cda-counter-row chosen-color-row" onclick="event.stopPropagation()">
    <span class="cda-label" title="${title}">${label}</span>
    <select class="chosen-color-select" aria-label="${escapeAttr(title)}" onchange="${setter}('${permId}', this.value)">
      <option value="">Choose…</option>
      ${options}
    </select>
  </div>`;
}

/* Options of a "pick" dropdown: plain strings, the current value selected. */
function _plainOptions(values, val) {
  return values.map(t => `<option value="${t}" ${val === t ? 'selected' : ''}>${t}</option>`).join('');
}

/* True if permId is a non-token copy card (has COPY effect and is not a token).
   Copy tokens should show bestow/mutate buttons; copy cards should not. */
function _isNonTokenCopyCard(perm) {
  if (!perm || perm.isToken) return false;
  // Imprint-driven copies (Dermotaxi) don't count: the imprint button still belongs on the source
  return Battlefield.effects.some(e =>
    e.sourceId === perm.id &&
    e.type === EFFECT_TYPE.COPY &&
    !(e.params && (e.params.copyFromExiledCard || e.params.copiesAbilitySource || e.params.massCopy))
  );
}

/* Render X value input for cards with variable X */
function renderXValueInput(perm) {
  // null = the letter X (counted as 0); 0 = explicitly 0
  const displayVal = perm.xValue === null ? 'X' : (perm.xValue === 0 ? '' : perm.xValue);
  return `<div class="cda-counter-row" onclick="event.stopPropagation()">
    <span class="cda-label" title="Variable X value">X =</span>
    <input type="text" class="cda-counter-input" value="${displayVal}"
           placeholder="X" title="Adjust X value (type a number, or 'X' to display as variable)"
           onchange="setXValue('${perm.id}', this.value)"
           style="width:50px;text-align:center;">
  </div>`;
}

function setXValue(permId, rawValue) {
  // "X" or empty is null (displayed as X, counted as 0)
  const strVal = String(rawValue).trim();
  const numVal = (strVal === '' || strVal.toLowerCase() === 'x') ? null : (parseInt(strVal) || 0);
  Battlefield.setXValue(permId, numVal);
  _evalAndRender();
}

/* Toggle for a spell's optional additional cost ("Kicked", "Bargained", "Mayhem cost paid").
   A spell with two cast conditions (Cankerous Thirst: "{B} spent", "{G} spent") gets two. */
function renderAdditionalCostToggle(perm, questions) {
  const button = ({ slot, label: words }) => {
    const suffix = slot > 1 ? String(slot) : '';
    const paid = !!perm['additionalCostPaid' + suffix];
    // ("Opponent #2 does", Orzhov Advokist: the second of the controller's opponents, by name.)
    const label = words.replace(/^Opponent #(\d)/, (m, n) => (Battlefield.players.filter(p => p.id !== perm.controller)[n - 1] || { name: m }).name);
    return `<button class="ts-action-btn configure mutate-btn${paid ? ' mutate-active' : ''}"
            onclick="event.stopPropagation(); toggleAdditionalCostPaid('${perm.id}', ${slot})"
            title="${perm.isSpell || perm.isManualEffect ? 'Whether this was true when the spell or ability resolved' : 'Whether this is true of the permanent right now'}">${escapeHtml(label)}: ${paid ? 'Yes' : 'No'}</button>`;
  };
  return `<div class="cda-counter-row" onclick="event.stopPropagation()">
    ${questions.map(button).join('')}
  </div>`;
}

function toggleAdditionalCostPaid(permId, slot = 1) {
  const perm = Battlefield.getPermById(permId);
  if (!perm) return;
  Battlefield.setAdditionalCostPaid(permId, !perm['additionalCostPaid' + (slot > 1 ? slot : '')], slot);
  _evalAndRender();
}

function renderCDAInput(perm) {
  const val = perm.cdaUserValue ?? '';
  const cdaEff = Battlefield.effects.find(e => e.sourceId === perm.id &&
    ((e.type === EFFECT_TYPE.CDA_PT && (e.params.userAdjustable || (!e.params.forEachDesc && !e.params.compute))) ||
     (e.type === EFFECT_TYPE.MODIFY_PT && e.params.forEachDesc !== undefined && e.params.userAdjustable)));
  const forEachDesc = cdaEff?.params?.forEachDesc || '';
  const placeholder = forEachDesc ? `# ${forEachDesc}` : '#';
  const title = forEachDesc ? `Count of: ${forEachDesc}` : 'CDA count (e.g. card types in graveyard)';
  return `<div class="cda-counter-row" onclick="event.stopPropagation()">
    <input type="number" class="cda-counter-input" value="${val}" min="0" max="999"
           placeholder="${escapeAttr(placeholder)}"
           title="${escapeAttr(title)}"
           onchange="setCDAValue('${perm.id}', parseInt(this.value) || 0)">
    ${forEachDesc ? `<span class="cda-label" title="${escapeAttr(forEachDesc)}">${escapeHtml(forEachDesc.length > 24 ? forEachDesc.slice(0, 22) + '...' : forEachDesc)}</span>` : ''}
  </div>`;
}

/* "Roll a six-sided die twice. Its base power becomes the first result and its base toughness
   becomes the second result" (Vedalken Squirrel-Whacker): the two results, typed in. */
function renderRollResultInputs(perm, effect) {
  const results = perm.rollResults || [];
  const max = (effect.params && effect.params.dieSides) || 99;
  // ("Exiled card's power", "… toughness": Bioplasm.)
  const own = effect.params && effect.params.rollLabels, labels = own || ['First result', 'Second result'];
  const box = (i, label) => `<label class="times-attacked-row" title="${escapeAttr(own ? label : label + ' (base ' + (i ? 'toughness' : 'power') + ')')}">
      <input type="number" class="cda-counter-input" value="${results[i] ?? ''}" min="${own ? 0 : 1}" max="${max}"
             onchange="setRollResult('${perm.id}', ${i}, this.value === '' ? null : parseInt(this.value, 10))">
      <span class="cda-label">${escapeHtml(label)}</span>
    </label>`;
  return `<div class="cda-counter-row times-attacked-rows" onclick="event.stopPropagation()">
    ${labels.map((l, i) => box(i, l)).join('')}
  </div>`;
}

function setRollResult(permId, index, value) {
  Battlefield.setRollResult(permId, index, value);
  _evalAndRender();
}

/* "For each time it has attacked this turn" (Moraug): one count per creature the effect reaches,
   kept on that creature (Battlefield.setTimesAttacked). */
function renderTimesAttackedInputs(effect) {
  const states = Battlefield.getAllFinalStates();
  // Who it reaches whatever the counts are (effectAppliesToPerm hides a "for each" at 0)
  const reach = Object.assign({}, effect, { params: Object.assign({}, effect.params, { forEachDesc: undefined }) });
  const reached = Battlefield.permanents.filter(q => {
    const st = states.get(q.id);
    if (!st || q.isManualEffect || !(st.types || []).includes('Creature')) return false;
    try { return effectAppliesToPerm(reach, st, q, q.id, states); } catch (e) { return false; }
  });
  if (!reached.length) return '';
  return `<div class="cda-counter-row times-attacked-rows" onclick="event.stopPropagation()">
    <span class="cda-label">Times attacked this turn:</span>
    ${reached.map(q => `<label class="times-attacked-row" title="How many times ${escapeAttr(q.name)} has attacked this turn">
      <input type="number" class="cda-counter-input" value="${q.timesAttackedThisTurn || 0}" min="0" max="99"
             onchange="setTimesAttacked('${q.id}', parseInt(this.value) || 0)">
      <span class="cda-label">${escapeHtml(q.name + (q.label ? ' ' + q.label : ''))}</span>
    </label>`).join('')}
  </div>`;
}

function setTimesAttacked(permId, value) {
  Battlefield.setTimesAttacked(permId, value);
  _evalAndRender();
}

function setCDAValue(permId, value) {
  Battlefield.setCDAValue(permId, value);
  _evalAndRender();
}

/* Render a card name text input for cards with "choose a creature card name" (or, Alpine Moon,
   "a nonbasic land card name") */
function renderChosenCardNameInput(perm) {
  // ("I, II, III — Choose a creature card name": one a chapter, kept as "A; B; C", Day of the Moon.)
  if (perm.cardNameCount) return Array.from({ length: perm.cardNameCount }, (_, i) => _cardNameBox(perm, i)).join('');
  return _cardNameBox(perm, null);
}

function _cardNameBox(perm, slot) {
  const val = slot === null ? perm.chosenCardName || '' : ((perm.chosenCardName || '').split(';')[slot] || '').trim();
  const key = slot === null ? perm.id : `${perm.id}#${slot}`;
  return `<div class="cda-counter-row chosen-type-row" onclick="event.stopPropagation()">
    <span class="cda-label" title="Choose a card name">${slot === null ? 'Name' : 'Chapter ' + ['I', 'II', 'III', 'IV'][slot]}:</span>
    <div class="chosen-type-wrapper">
      <input type="text" class="chosen-type-input" value="${escapeAttr(val)}"
             placeholder="e.g. Grizzly Bears" autocomplete="off"
             title="Choose a card name"
             id="chosen-name-${key}"
             oninput="_cardNameAutocompleteForChosen('${key}', this.value)"
             onchange="setChosenCardName('${key}', this.value)"
             onkeydown="if(event.key==='Enter'){this.blur();}">
      <div class="chosen-type-autocomplete" id="chosen-name-ac-${key}"></div>
    </div>
  </div>`;
}

let _cardNameSearchTimeout = null;
function _cardNameAutocompleteForChosen(permId, query) {
  const dropdown = document.getElementById('chosen-name-ac-' + permId);
  if (!dropdown) return;
  if (!query || query.length < 2) { dropdown.style.display = 'none'; return; }
  // Debounce Scryfall API calls
  if (_cardNameSearchTimeout) clearTimeout(_cardNameSearchTimeout);
  _cardNameSearchTimeout = setTimeout(async () => {
    try {
      const res = await fetch(`https://api.scryfall.com/cards/autocomplete?q=${encodeURIComponent(query)}&include_extras=false`);
      const data = await res.json();
      const matches = (data.data || []).slice(0, 8);
      if (matches.length === 0) { dropdown.style.display = 'none'; return; }
      dropdown.innerHTML = matches.map(m =>
        `<div class="chosen-type-option" onmousedown="event.preventDefault(); _selectChosenCardName('${permId}', '${escapeAttr(m)}')">${escapeHtml(m)}</div>`
      ).join('');
      dropdown.style.display = 'block';
    } catch (e) {
      dropdown.style.display = 'none';
    }
  }, 250);
}

function _selectChosenCardName(permId, name) {
  const input = document.getElementById('chosen-name-' + permId);
  if (input) input.value = name;
  const dropdown = document.getElementById('chosen-name-ac-' + permId);
  if (dropdown) dropdown.style.display = 'none';
  setChosenCardName(permId, name);
}

function setChosenCardName(permId, name) {
  let trimmed = (name || '').trim();
  const [id, slot] = String(permId).split('#');
  if (slot !== undefined) {
    const perm = Battlefield.getPermById(id), names = ((perm && perm.chosenCardName) || '').split(';').map(n => n.trim());
    while (names.length <= +slot) names.push('');
    names[+slot] = trimmed;
    trimmed = names.some(Boolean) ? names.join('; ') : '';
    permId = id;
  }
  Battlefield.setChosenCardName(permId, trimmed || null);
  _evalAndRender();
}

/* Render a creature type text input for cards with "choose a creature type" */
function renderChosenCreatureTypeInput(perm) {
  const val = perm.chosenCreatureType || '';
  return `<div class="cda-counter-row chosen-type-row" onclick="event.stopPropagation()">
    <span class="cda-label" title="Choose a creature type">Type:</span>
    <div class="chosen-type-wrapper">
      <input type="text" class="chosen-type-input" value="${escapeAttr(val)}"
             placeholder="e.g. Vampire" autocomplete="off"
             title="Choose a creature type"
             id="chosen-type-${perm.id}"
             oninput="_creatureTypeAutocompleteForChosen('${perm.id}', this.value)"
             onchange="setChosenCreatureType('${perm.id}', this.value)"
             onkeydown="if(event.key==='Enter'){this.blur();}">
      <div class="chosen-type-autocomplete" id="chosen-type-ac-${perm.id}"></div>
    </div>
  </div>`;
}

function _creatureTypeAutocompleteForChosen(permId, query) {
  const dropdown = document.getElementById('chosen-type-ac-' + permId);
  if (!dropdown) return;
  if (!query || query.length < 1) { dropdown.style.display = 'none'; return; }
  const q = query.toLowerCase();
  const matches = creatureTypeChoicesFor(Battlefield.getPermById(permId)).filter(t => t.toLowerCase().startsWith(q)).slice(0, 8);
  if (matches.length === 0) { dropdown.style.display = 'none'; return; }
  dropdown.innerHTML = matches.map(m =>
    // (The type is read off the element: C'tan and Jem'Hadar would end a quoted argument.)
    `<div class="chosen-type-option" data-type="${escapeAttr(m)}" onmousedown="event.preventDefault(); _selectChosenCreatureType('${permId}', this.dataset.type)">${escapeHtml(m)}</div>`
  ).join('');
  dropdown.style.display = 'block';
}

function _selectChosenCreatureType(permId, type) {
  const input = document.getElementById('chosen-type-' + permId);
  if (input) input.value = type;
  const dropdown = document.getElementById('chosen-type-ac-' + permId);
  if (dropdown) dropdown.style.display = 'none';
  setChosenCreatureType(permId, type);
}

function setChosenCreatureType(permId, type) {
  const trimmed = (type || '').trim();
  const perm = Battlefield.getPermById(permId);
  const chosen = trimmed ? TypeCatalog.creatureTypeNamed(trimmed, creatureTypeChoicesFor(perm)) : null;
  if (trimmed && !chosen) {
    // "Choose a creature type other than Wall" (Standardize).
    const barred = TypeCatalog.creatureTypeNamed(trimmed, _creatureTypesExcludedBy(perm && (perm.originalOracleText || perm.oracleText)));
    _showSBAToast(barred ? `Cannot choose "${barred}". This card chooses a creature type other than ${barred}.` : creatureTypeRefusal(trimmed));
    renderAll();   // puts the type chosen before back in the box
    return;
  }
  Battlefield.setChosenCreatureType(permId, chosen);
  _evalAndRender();
}

/* Why typed text cannot be chosen as a creature type. */
function creatureTypeRefusal(text) {
  const silver = TypeCatalog.creatureTypeNamed(text, TypeCatalog.silverTypes());
  if (!silver) return `Cannot choose "${text}". It is not a creature type.`;
  return Battlefield.silverBorder
    ? `Cannot choose "${silver}". A creature type of several words cannot be written into a card's text here.`
    : `Cannot choose "${silver}". It is a silver-bordered creature type, and Silver border is off.`;
}

/* Render a basic land type dropdown for cards with "choose a basic land type" */
function renderChosenLandTypeInput(perm) {
  const val = perm.chosenLandType || '';
  const basics = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
  // "Choose a nonbasic land type" (March from Velis Vel): every land type but the five basics.
  const nonbasic = /\bchoose a nonbasic land type\b/i.test(perm.originalOracleText || '');
  // "Choose a land type" (Barbarian Guides): the basics first, then every other land type.
  const anyType = /\bchoose a land type\b/i.test(perm.originalOracleText || '');
  const others = (nonbasic || anyType)
    ? [...TypeCatalog.officialSubtypes.land].filter(t => !basics.includes(t)).sort()
    : [];
  const types = nonbasic ? others : [...basics, ...others];
  return _pickSelectRow('Land type:', `Choose a ${nonbasic ? 'nonbasic ' : anyType ? '' : 'basic '}land type`,
    'setChosenLandType', perm.id, _plainOptions(types, val));
}

function setChosenLandType(permId, type) {
  Battlefield.setChosenLandType(permId, type || null);
  _evalAndRender();
}

const CHOICE_COLORS = ['White', 'Blue', 'Black', 'Red', 'Green'];

/* "The color or colors of your choice" (Scuttlemutt), chosen as "White, Red": a list for each color chosen, and one more for another. */
function _colorListRows(permId, chosen, setter) {
  const taken = chosen ? chosen.split(', ') : [];
  return [...taken, null].slice(0, 5).map((c, i) => _pickSelectRow(i ? 'And:' : 'Color:', i ? 'Choose another color' : 'Choose a color or colors', `${setter}.bind(null, ${i})`, permId,
    _plainOptions(CHOICE_COLORS.filter(x => x === c || !taken.includes(x)), c || ''))).join('');
}

/* Render a color dropdown for cards with "choose a color" */
function renderChosenColorInput(perm) {
  const val = perm.chosenColor || '';
  if (perm.chosenColorMany) return _colorListRows(perm.id, val, 'setChosenColorAt');
  return _pickSelectRow('Color:', 'Choose a color', 'setChosenColor', perm.id,
    _plainOptions([...(perm.chosenColorOr ? [perm.chosenColorOr] : []), ...CHOICE_COLORS], val));
}

/* Render a card type dropdown for cards with "choose a card type" (e.g. Serra's Emissary) */
function renderChosenCardTypeInput(perm) {
  const val = perm.chosenCardType || '';
  const types = ['Artifact', 'Battle', 'Creature', 'Enchantment', 'Instant', 'Land', 'Planeswalker', 'Sorcery', 'Tribal'];
  return _pickSelectRow('Card type:', 'Choose a card type', 'setChosenCardType', perm.id, _plainOptions(types, val));
}

/* Render a dropdown for "choose two abilities from among …" (Greymond, Avacyn's Stalwart):
   every way of choosing that many of the listed abilities. */
function renderChosenAbilitiesInput(perm) {
  const val = perm.chosenAbilities || '';
  const picks = [];
  const walk = (start, taken) => {
    if (taken.length === (perm.abilityChoiceCount || 2)) { picks.push(taken); return; }
    for (let i = start; i < (perm.abilityChoices || []).length; i++) walk(i + 1, [...taken, perm.abilityChoices[i]]);
  };
  walk(0, []);
  const options = picks.map(p => {
    const text = p.length > 2 ? p.slice(0, -1).join(', ') + ', and ' + p[p.length - 1] : p.join(' and ');
    return `<option value="${escapeAttr(text)}" ${val === text ? 'selected' : ''}>${escapeHtml(text.charAt(0).toUpperCase() + text.slice(1))}</option>`;
  }).join('');
  return _pickSelectRow('Abilities:', 'Choose abilities', 'setChosenAbilities', perm.id, options);
}

/* "As this creature enters, it becomes your choice of a 3/3 creature, a 2/2 creature with flying, or …" (Primal Plasma). */
function renderChosenFormInput(perm) {
  // (Prototype: as printed unless it was cast as the smaller card.)
  const cast = (perm.formChoices || []).some(f => f.cast);
  return _pickSelectRow(cast ? 'Cast as:' : 'Enters as:', cast ? 'The full-size card' : 'Choose what it enters as', 'setChosenForm', perm.id, _plainOptions((perm.formChoices || []).map(f => f.words), perm.chosenForm || ''));
}

function setChosenForm(permId, words) {
  Battlefield.setChosenForm(permId, words || null);
  _evalAndRender();
}

/* "As this enchantment enters, choose Jeskai or Temur" (Frostcliff Siege). */
function renderChosenSideInput(perm) {
  const words = perm._sideData ? perm._sideData.words : [];
  return _pickSelectRow('Side:', `Choose ${escapeAttr(words.join(' or '))}`, 'setChosenSide', perm.id, _plainOptions(words, perm.chosenSide || ''));
}

function setChosenSide(permId, word) {
  Battlefield.setChosenSide(permId, word || null);
  _evalAndRender();
}

/* A number, a planeswalker type or two basic land types, or a word for each player (_optionChoiceOf). */
function renderChosenOptionInput(perm) {
  const choice = perm.optionChoice, words = _optionWords(choice), val = perm.chosenOption || '';
  if (choice.kind !== 'players') return _pickSelectRow(choice.label + ':', `Choose ${choice.kind === 'landPair' ? 'two basic land types' : 'a ' + choice.label.toLowerCase()}`, 'setChosenOption', perm.id, _plainOptions(words, val));
  return Battlefield.players.map(pl => {
    const mine = (val.split(',').find(x => x.startsWith(pl.id + ':')) || '').slice(pl.id.length + 1);
    return _pickSelectRow(escapeHtml(pl.name) + ':', `Choose ${words.join(' or ')}`, `((id, word) => setChosenOptionOfPlayer(id, '${pl.id}', word))`, perm.id,
      words.map(w => `<option value="${escapeAttr(w)}" ${mine === w ? 'selected' : ''}>${escapeHtml(capitalizeFirst(w))}</option>`).join(''));
  }).join('');
}

function setChosenOption(permId, option) {
  Battlefield.setChosenOption(permId, option || null);
  _evalAndRender();
}

function setChosenOptionOfPlayer(permId, playerId, word) {
  const others = ((Battlefield.getPermById(permId) || {}).chosenOption || '').split(',').filter(x => x && x.split(':')[0] !== playerId);
  setChosenOption(permId, [...others, ...(word ? [`${playerId}:${word}`] : [])].sort().join(','));
}

/* "As this creature enters, choose odd or even" (Lavabrink Venturer), or as a fired ability resolves (Twins of Discord). */
function renderChosenParityInput(perm) {
  const val = perm.chosenParity || '';
  return _pickSelectRow('Mana value:', 'Choose odd or even. Zero is even.', 'setChosenParity', perm.id,
    ['odd', 'even'].map(q => `<option value="${q}" ${val === q ? 'selected' : ''}>${capitalizeFirst(q)}</option>`).join(''));
}

function setChosenParity(permId, parity) {
  Battlefield.setChosenParity(permId, parity || null);
  _evalAndRender();
}

/* "As this creature enters, choose a player / an opponent" (True-Name Nemesis, Nyxathid). */
function renderChosenPlayerInput(perm) {
  const who = perm.chosenPlayerNotYou ? 'opponent' : 'player';
  return _pickSelectRow(capitalizeFirst(who) + ':', `Choose ${who === 'opponent' ? 'an' : 'a'} ${who}`, 'setChosenPlayer', perm.id,
    buildPlayerSelectOptions(getPlayerCandidates(perm.id, 'chosen'), perm.chosenPlayerId || ''));
}

function setChosenPlayer(permId, playerId) {
  Battlefield.setChosenPlayer(permId, playerId || null);
  _evalAndRender();
}

function setChosenAbilities(permId, abilities) {
  Battlefield.setChosenAbilities(permId, abilities || null);
  _evalAndRender();
}

function setChosenCardType(permId, type) {
  Battlefield.setChosenCardType(permId, type || null);
  _evalAndRender();
}

/* The i-th of several colors; an empty choice takes it away. */
function _colorListWith(chosen, i, color) {
  const colors = chosen ? chosen.split(', ') : [];
  colors.splice(i, 1, ...(color ? [color] : []));
  return colors.join(', ');
}
function setChosenColorAt(i, permId, color) {
  setChosenColor(permId, _colorListWith((Battlefield.getPermById(permId) || {}).chosenColor, i, color));
}
function setCopyColorAt(i, permId, color) {
  Battlefield.setCopyColors(permId, _colorListWith((Battlefield.getPermById(permId) || {}).copyColors, i, color));
  _evalAndRender();
}

function setChosenColor(permId, color) {
  Battlefield.setChosenColor(permId, color || null);
  _evalAndRender();
}

