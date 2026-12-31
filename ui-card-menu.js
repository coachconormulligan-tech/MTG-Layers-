/* [KEY: CARD-MENU]
   The menu of a card, on the battlefield or in another zone (ui-zones.js): a card held on a phone, a right-click
   or a press on the selected card with a mouse. The board's Options (openBoardOptions) is the same menu.
   One item list feeds the menu and the keyboard shortcuts, and every item calls a handler that already exists
   elsewhere (toggleTapped, flipCard, setFaceDown, openAbilityPopup, ...): no game logic here.

   An item is { label, run } with optional { key, hint, danger, off: why it can't be used }. Others:
     { sep: true }                        a divider
     { label, children: [items] }         a submenu
     { label, on: true }                  the choice in force, in a submenu
     { label, toggle: true|false, run }   a switch: the menu stays open
     { label, img, ... }                  a card to choose, its picture before the label (ui-choices.js)
     { ..., wide: true }                  the hint is a sentence, on lines of its own
     { ..., words: ['Yes', 'No'] }        words in place of the switch
     { label, value, step(by) }           a number with a minus and a plus: the menu stays open
     { html }                             a control of its own
   ========================================================================= */

let _cardMenuActions = [];

function buildCardMenuItems(permId) {
  const p = Battlefield.getPermById(permId);
  if (!p) return [];
  const items = [];
  const sep = () => { if (items.length && !items[items.length - 1].sep) items.push({ sep: true }); };
  const last = () => {
    sep();
    const zones = zonesForPerm(p);
    if (zones.length) items.push(zones.length === 1 ? { label: 'Move to the ' + _zoneName(zones[0]).toLowerCase(), run: () => movePermToZone(permId, zones[0]) }
      : { label: 'Move to', children: zones.map(z => ({ label: _zoneName(z), run: () => movePermToZone(permId, z) })) });
    items.push({ label: 'Remove', danger: true, run: () => removePermanent(permId) });
    return items;
  };
  items.push(...phoneChoiceItems(permId).items);

  // A spell or a fired ability is no permanent.
  if (p.isManualEffect || p.isSpell || p.isEmblem) return last();

  const fs = Battlefield.getAllFinalStates().get(permId);
  const isCreature = fs ? (fs.types || []).includes('Creature') : (p.printedTypes || []).includes('Creature');
  const traits = p.traits || [];

  // (What the rules say against an action stands under it; pressed, it is done all the same and said again: saidAgainst.)
  const against = (act) => capitalizeFirst(Battlefield.againstRules(permId, act));
  items.push({ label: p.tapped ? 'Untap' : 'Tap', key: 'T', hint: against('untap'), run: () => toggleTapped(permId) });
  if (isCreature) {
    // Only the player whose turn it is attacks; a creature blocks only when its controller is being attacked. There is no such attacker or
    // blocker otherwise, so the item is off, with the reason (Battlefield.toggleAttacking / toggleBlocking refuse it too).
    const combatStates = Battlefield.getAllFinalStates();
    const cs = combatStates.get(permId), attacks = traits.includes('Attacking'), blocks = traits.includes('Blocking');
    items.push({ label: attacks ? 'Stop attacking' : 'Attack', key: 'A', hint: against('attack'),
      off: attacks || _mayAttackState(cs) ? '' : 'Only the player whose turn it is attacks.', run: () => toggleAttacking(permId) });
    if (Battlefield.players.length > 1 || blocks) {
      items.push({ label: blocks ? 'Stop blocking' : 'Block', key: 'B', hint: against('block'),
        off: blocks || _mayBlockState(cs, combatStates) ? '' : _combatCtrl(cs) === _turnPlayerId() ? 'Only a player who is attacked blocks.' : `Nothing attacks ${Battlefield.getPlayerName(_combatCtrl(cs))}.`, run: () => toggleBlocking(permId) });
    }
  }
  // One or two abilities are fired from here; more have a list of their own. On a phone none is here: an ability is pressed itself, in the
  // card's details (_fireButtons, ui-inspector.js).
  const abilities = isPhoneLayout() ? [] : abilitiesToFire(permId);
  if (abilities.length > 2) items.push({ label: 'Abilities', hint: String(abilities.length), run: () => openAbilityPopup(permId) });
  else items.push(...abilities.map(a => ({ label: a.verb, hint: _abilityHint(a, permId), against: capitalizeFirst(_firedAgainst(permId, a.ab, a.limit, a.count)), wide: true, off: a.off, run: a.run })));
  for (const c of Battlefield.entryChoicesOf(permId)) items.push({ label: c.label, toggle: c.on, run: () => { Battlefield.setEntryChoice(permId, c.key, !c.on); renderAll(); } });
  for (const m of Battlefield.turnMarksOf(permId)) items.push({ label: m.label, toggle: m.on, run: () => { Battlefield.setTurnMark(permId, m.key, !m.on); renderAll(); } });
  if (Battlefield.turnsOver(permId)) items.push({ label: Battlefield.turnsOver(permId) === 'copy' || (p.scryfallData || {}).layout === 'flip' ? 'Flip' : 'Transform', key: 'F', hint: against('transform'), off: p.isFaceDown ? 'It is face down.' : '', run: () => flipCard(permId) });
  if (p.isFaceDown) items.push({ label: 'Turn face up', hint: against('up'), run: () => turnFaceUp(permId) });
  if (p.isChooseableFace) items.push({ label: 'Choose half', run: () => openDualOptionsPopup(permId) });
  if (Battlefield.roomOf(permId)) items.push({ label: 'Room options', run: () => openDualOptionsPopup(permId) });
  items.push({ label: 'Counters', hint: _counterTotal(p.counters), run: () => openCounters(permId) });
  if (p._classLevelThresholds) {
    const top = Math.max(...p._classLevelThresholds.values()), at = p.classLevel || 1;
    items.push({ label: 'Class level', value: at, min: 1, max: top, step: (by) => modifyClassLevel(permId, by) });
  }

  if (p.imageUri && !p.isFaceDown) items.push({ label: 'Change version', run: () => openPrintingModal(permId) });

  // What the timestamp panel offers for this card, offered here too.
  const eff = getEffectInfo(permId, fs);
  if (eff.hasCopyToken) items.push({ label: 'Choose what it copies', run: () => openCopyModal(permId) });
  if (eff.hasText && eff.textChangeType !== 'volrath_text') items.push({ label: 'Edit text change', run: () => openTextChangeModal(permId) });
  if (eff.hasExchangeControl) items.push({ label: 'Exchange control', run: () => openExchangeControlModal(permId) });
  const notCopyCard = !_isNonTokenCopyCard(p);
  if (p.hasMutate && notCopyCard) items.push({ label: 'Mutate', run: () => openMutateModal(permId) });
  const stack = Battlefield.getStack(permId);
  if (stack?.filter(id => Battlefield.getPermById(id)).length >= 2) items.push({ label: 'Remove from mutate stack', run: () => removeMutate(permId) });
  if (p.hasBestow && notCopyCard) items.push({ label: 'Bestow', run: () => openBestowModal(permId) });
  if (Battlefield.getBestowTarget(permId)) items.push({ label: 'Remove bestow', run: () => removeBestow(permId) });

  // (One phased out with what it is attached to phases in only with it, CR 702.26h.)
  const phase = p.phasedOutWith ? null : { label: p.phasedOut ? 'Phase in' : 'Phase out', hint: against('phaseIn'), run: () => togglePhased(permId) };
  if (phase && p.phasedOut) items.push(phase);
  const down = (label, mode, hint) => ({ label, hint, run: () => setFaceDown(permId, mode) });
  sep();
  const analyze = { label: 'Analyze', run: () => openAnalyzeAbilities(permId) }, phone = isPhoneLayout();
  if (!phone) items.push(analyze);
  items.push({ label: 'More', children: [
    ...(phone ? [analyze] : []),
    ...(p.isFaceDown ? [] : [down('Turn face down', 'morph', against('down') || 'Morph'), down('Manifest', 'manifest', 'Face down'), down('Cloak', 'cloak', 'Face down, ward {2}'),
      ...(_hasDisguise(p) ? [down('Disguise', 'disguise', 'Cast face down, ward {2}')] : [])]),
    ...(phase && !p.phasedOut ? [phase] : []),
    { label: 'Stickers', run: () => openStickerModal(permId) },
  ] });
  return last();
}

/* An ability's words under its verb, without the verb again ("Equip" over "{1}"). */
function _abilityHint(a, permId) {
  const text = _abilityFullTextShown(a.ab.fullText, permId);
  return text.startsWith(a.verb + ' ') ? capitalizeFirst(text.slice(a.verb.length + 1)) : text;
}

/* "Disguise {1}{U}" (CR 702.168a): only a card with it can be cast face down with ward {2}. */
function _hasDisguise(p) { return /^Disguise(?:\s|\u2014)/im.test(p.oracleText || ''); }

/* The items of any card's menu, from its key (ui-zones.js) or its id. */
function _menuItemsFor(key) {
  if (zoneRef(key)) return buildZoneMenuItems(key);
  const p = Battlefield.getPermById(key);
  return p && p.isEmblem ? buildEmblemMenuItems(p) : buildCardMenuItems(key);
}

function openCardMenu(event, key) {
  const ref = zoneRef(key), perm = ref ? null : Battlefield.getPermById(key);
  if (!ref && !perm) { closeCardMenu(); return; }
  if (ref) selectZoneCard(key);
  else if (Battlefield.inspectedId !== key) selectInspected(key);
  const name = ref ? (ref.entry && ref.entry.isFaceDown ? 'Face-down card' : zoneCardState(ref).final.name || ref.card.name) : perm.name + (perm.label ? ' ' + perm.label : '');
  _openMenu({ title: name, build: () => _menuItemsFor(key), x: event.clientX, y: event.clientY,
    owns: (el) => el.closest('#battlefield .bf-card')?.dataset.id === key });
}

/* The board's own menu: how it is shown, its file and link, and on a phone the site's pages (the header is hidden there). */
function openBoardOptions() {
  const btn = document.getElementById('bf-options-btn');
  const r = btn.getBoundingClientRect();
  const page = (label, hash) => ({ label, run: () => { location.hash = hash; } });
  const phone = isPhoneLayout();
  const shown = () => [
    { html: `<label class="card-menu-item card-menu-range"><span class="card-menu-label">Card size</span>
        <input type="range" min="100" max="${_maxCardSize()}" step="${isPhoneLayout() ? 1 : 10}" value="${_bfCardSize}" oninput="setBfCardSize(this.value)" onchange="setBfCardSize(this.value, true)"></label>` },
    { label: 'Live text', toggle: _liveTextOn, run: toggleLiveText },
    { label: 'Show fired abilities', toggle: !_hideAbilityPseudoPerms, run: toggleHideAbilityPerms },
    { label: 'Silver border', hint: 'Un-set creature types', toggle: !!Battlefield.silverBorder, run: toggleSilverBorder },
    ...(phone ? [{ label: 'Highlight changes', hint: 'What is not as printed', toggle: _highlightChanges, run: toggleHighlightChanges }] : []),   // (elsewhere beside the state itself)
  ];
  const files = [
    { label: 'Save to a file', run: exportBoard },
    { label: 'Open a file', run: importBoard },
    { label: phone && navigator.share ? 'Share a link to this board' : 'Copy a link to this board', run: shareBoard },
  ];
  const tour = { label: 'Take the tour', run: startSandboxTour };
  // (On a phone in groups, each opened when it is wanted: a few lines in place of fifteen.)
  _openMenu({ title: 'Options', x: r.right - 236, y: r.bottom + 6, owns: (el) => btn.contains(el), build: () => [
    { label: 'New board', run: startNewBoard },
    ...(phone ? [{ label: 'Save and share', children: files }, { label: 'Display', children: shown() },
      { label: 'Help and about', children: [tour, page('How to use', 'tutorial'), page('About', 'about'), page('Report a card interaction', 'contact'),
        { label: 'Support this tool', hint: 'Ko-fi', run: () => window.open('https://ko-fi.com/mulliman', '_blank', 'noopener') }] }]
      : [{ sep: true }, ...shown(), { sep: true }, ...files, { sep: true }, tour, { label: 'Keyboard shortcuts', key: '?', run: openShortcutsHelp }]),
    { sep: true },
    { label: 'Clear all', danger: true, run: clearBoard },
  ] });
}

/* On a phone the menu goes back down as it came up. It is gone for everything else at once: no id, no presses. */
function _sheetOut(el, to) {
  if (!isPhoneLayout() || !el.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.remove(); return; }
  el.removeAttribute('id');
  el.style.pointerEvents = 'none';
  el.animate([{}, to], { duration: 170, easing: 'ease-in', fill: 'forwards' });
  setTimeout(() => el.remove(), 170);
}

function closeCardMenu() {
  const menu = document.getElementById('card-menu');
  if (!menu) return false;
  if (menu._close) {
    document.removeEventListener('click', menu._close, true);
    document.removeEventListener('contextmenu', menu._close, true);
    menu._close = null;
  }
  _sheetOut(menu, { transform: 'translateY(100%)' });
  const backdrop = document.getElementById('card-menu-backdrop');
  if (backdrop) _sheetOut(backdrop, { opacity: 0 });
  _cardMenuActions = [];
  return true;
}

function _cardMenuClamp(menu, x, y) {
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - w - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - h - 8)) + 'px';
}

function _menuItemHtml(it) {
  if (it.sep) return '<div class="card-menu-sep"></div>';
  if (it.html) return it.html;
  // (Under its words what the rules say against it, or why it is off.)
  const said = (text) => text ? `<span class="card-menu-hint">${symbolsHtml(escapeHtml(text))}</span>` : '';
  const label = `<span class="card-menu-label">${escapeHtml(it.label)}${it.off && !it.wide ? said(it.off) : said(it.hint) + said(it.off || it.against)}</span>`;
  if (it.children) {
    return `<div class="card-menu-group">
        <button class="card-menu-item card-menu-parent" data-group="${escapeAttr(it.label)}" onclick="_cardMenuToggleGroup(this)" aria-expanded="false">${label}${uiIcon('chevron')}</button>
        <div class="card-menu-sub">${it.children.map(_menuItemHtml).join('')}</div>
      </div>`;
  }
  const add = (run) => _cardMenuActions.push(run) - 1;
  if (it.step) {
    const btn = (by, icon, name, off) => `<button class="step-btn" onclick="_cardMenuKeep(${add(() => it.step(by))})" aria-label="${name}"${off ? ' disabled' : ''}>${uiIcon(icon)}</button>`;
    return `<div class="card-menu-item card-menu-step">${label}<span class="step">${btn(-1, 'minus', 'One less', it.value <= (it.min || 0))}<span class="step-value">${it.value}</span>${btn(1, 'plus', 'One more', it.max != null && it.value >= it.max)}</span></div>`;
  }
  if (it.toggle !== undefined) {
    return `<button class="card-menu-item" role="menuitemcheckbox" aria-checked="${it.toggle}" onclick="_cardMenuKeep(${add(it.run)})">${label}${it.words ? `<span class="card-menu-key">${it.words[it.toggle ? 0 : 1]}</span>` : SWITCH_HTML}</button>`;
  }
  return `<button class="card-menu-item${it.danger ? ' card-menu-danger' : ''}${it.wide ? ' card-menu-wide' : ''}" role="menuitem" onclick="_cardMenuRun(${add(it.run)})"${it.off ? ` disabled title="${escapeAttr(it.off)}"` : ''}>
      ${it.img ? `<img class="card-menu-img" src="${escapeAttr(it.img)}" alt="">` : ''}${label}${it.on ? uiIcon('check') : it.key ? `<kbd class="card-menu-key">${escapeHtml(it.key)}</kbd>` : ''}
    </button>`;
}

/* Show a menu at x, y (on a phone it comes up from the foot). `build` gives its items, again after a switch or a number is
   changed; `owns(el)` says whether el is what the menu was opened from: a press there closes it and does no more. */
function _openMenu({ title, head, build, x, y, owns, blur }) {
  closeCardMenu();
  const menu = document.createElement('div');
  menu.id = 'card-menu';
  menu.className = 'card-menu';
  menu.setAttribute('role', 'menu');
  if (isPhoneLayout()) {
    const backdrop = document.createElement('div');
    backdrop.id = 'card-menu-backdrop';
    backdrop.className = 'card-menu-backdrop' + (blur ? ' blurred' : '');
    document.body.appendChild(backdrop);
  }
  document.body.appendChild(menu);
  menu._x = x;
  menu._y = y;
  menu._draw = () => {
    const open = [...menu.querySelectorAll('.card-menu-group.open > .card-menu-parent')].map(b => b.dataset.group);
    _cardMenuActions = [];
    drawInto(menu, `<div class="card-menu-title">${escapeHtml(title)}</div>${typeof head === 'function' ? head() : head || ''}` + build().map(_menuItemHtml).join(''));
    menu.querySelectorAll('.card-menu-parent').forEach(b => { if (open.includes(b.dataset.group)) _cardMenuToggleGroup(b); });
    _cardMenuClamp(menu, menu._x, menu._y);
  };
  menu._draw();

  menu._close = (e) => {
    if (menu.contains(e.target)) return;
    closeCardMenu();
    if (isPhoneLayout() || (owns && owns(e.target))) { e.preventDefault(); e.stopPropagation(); }
  };
  setTimeout(() => {
    if (!menu.isConnected || !menu._close) return;   // (closed already, and only sliding out: it would swallow every press from here on)
    document.addEventListener('click', menu._close, true);
    document.addEventListener('contextmenu', menu._close, true);
  }, 0);
}

function _cardMenuToggleGroup(btn) {
  const open = btn.closest('.card-menu-group').classList.toggle('open');
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  const menu = document.getElementById('card-menu');
  if (menu) _cardMenuClamp(menu, menu._x, menu._y);
  if (open) btn.closest('.card-menu-group').scrollIntoView({ block: 'nearest' });
}

function _cardMenuRun(i) {
  const run = _cardMenuActions[i];
  closeCardMenu();
  if (run) run();
}

/* A switch or a number: done with the menu left open. */
function _cardMenuKeep(i) {
  const run = _cardMenuActions[i];
  if (run) run();
  document.getElementById('card-menu')?._draw();
}

/* Keyboard shortcuts on the inspected card: the keys shown beside the menu's
   items. Returns true when the key did something. */
function cardMenuShortcut(key) {
  const id = Battlefield.inspectedId;
  if (!id || !Battlefield.getPermById(id)) return false;
  const wanted = String(key).toUpperCase();
  const hit = buildCardMenuItems(id).flatMap(it => it.children || [it]).find(it => it.key === wanted);
  if (!hit) return false;
  closeCardMenu();
  // An item that is off says why instead.
  if (hit.off) _showSBAToast(hit.off);
  else hit.run();
  return true;
}
/* [END: CARD-MENU] */
