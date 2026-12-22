/* [KEY: CARD-MENU]
   The menu of a battlefield card: right-click the card, or the "More" button
   shown on hover (touch screens have no right-click). One item list
   (buildCardMenuItems) feeds the menu and the keyboard shortcuts, and every
   item calls a handler that already exists elsewhere (toggleTapped, flipCard,
   setFaceDown, modifyCounter, openAbilityPopup, ...): no game logic here.

   An item is { label, run } with optional { key, hint, danger }, a submenu is
   { label, children: [items] }, a divider is { sep: true }.
   ========================================================================= */

let _cardMenuActions = [];

function _cardMenuCounterTypes(perm) {
  const seen = new Set();
  const out = [];
  const add = (type, label) => {
    if (seen.has(type)) return;
    seen.add(type);
    out.push({ type, label: label || (type.charAt(0).toUpperCase() + type.slice(1)) });
  };
  for (const t of (perm.oracleCounterTypes || [])) add(t);
  for (const c of COUNTER_PRESETS) add(c.type, c.label);
  for (const p2 of Battlefield.permanents) (p2.oracleCounterTypes || []).forEach(t => add(t));
  return out;
}

function buildCardMenuItems(permId) {
  const p = Battlefield.getPermById(permId);
  if (!p) return [];
  const items = [];
  const sep = () => { if (items.length && !items[items.length - 1].sep) items.push({ sep: true }); };
  const remove = { label: 'Remove', danger: true, run: () => removePermanent(permId) };

  // A spell, a fired ability or an emblem is no permanent: it can only be removed.
  if (p.isManualEffect || p.isSpell || p.isEmblem) return [remove];

  const fs = Battlefield.getAllFinalStates().get(permId);
  const isCreature = fs ? (fs.types || []).includes('Creature') : (p.printedTypes || []).includes('Creature');
  const traits = p.traits || [];

  items.push({ label: 'Analyze', run: () => openAnalyzeAbilities(permId) });

  sep();
  // (Off, beside what stops it, for one that can't become untapped: Blossombind.)
  const untapStop = p.tapped ? Battlefield.untapStop(permId) : null;
  items.push({ label: p.tapped ? 'Untap' : 'Tap', key: 'T', hint: untapStop ? untapStop.by : '', off: untapStop ? _untapStopText(untapStop) : '', run: () => toggleTapped(permId) });
  if (p.isTransformable) items.push({ label: 'Transform', key: 'F', run: () => flipCard(permId) });
  if (p.isChooseableFace) items.push({ label: 'Choose half', run: () => openDualOptionsPopup(permId) });
  if (p.isRoom && p.roomFaces) items.push({ label: 'Room options', run: () => openDualOptionsPopup(permId) });
  if (p.isFaceDown) items.push({ label: 'Turn face up', run: () => turnFaceUp(permId) });
  else {
    const down = (label, mode, hint) => ({ label, hint, run: () => setFaceDown(permId, mode) });
    items.push({ label: 'Turn face down', children: [
      down('Morph', 'morph', '2/2 creature, no abilities'),
      down('Manifest', 'manifest', '2/2 creature, no abilities'),
      down('Cloak', 'cloak', '2/2 creature, ward {2}'),
    ] });
  }

  // (One phased out with what it is attached to phases in only with it, CR 702.26h.)
  const phaseStop = Battlefield.phaseInStop(permId);
  if (!p.phasedOutWith) items.push({ label: p.phasedOut ? 'Phase in' : 'Phase out', hint: phaseStop ? phaseStop.by : p.phasedOut ? '' : 'Treated as though it doesn\'t exist',
    off: phaseStop ? _phaseInStopText(phaseStop) : '', run: () => togglePhased(permId) });

  if (isCreature) {
    sep();
    // Only the player whose turn it is attacks; a creature blocks only when its controller is
    // being attacked (Battlefield.toggleAttacking / toggleBlocking refuse the rest).
    const combatStates = Battlefield.getAllFinalStates();
    const cs = combatStates.get(permId);
    if (traits.includes('Attacking') || _mayAttackState(cs)) items.push({ label: traits.includes('Attacking') ? 'Remove attacking' : 'Mark as attacking', key: 'A', run: () => toggleAttacking(permId) });
    if (traits.includes('Blocking') || _mayBlockState(cs, combatStates)) items.push({ label: traits.includes('Blocking') ? 'Remove blocking' : 'Mark as blocking', key: 'B', run: () => toggleBlocking(permId) });
  }

  sep();
  // (One that can't be put on it is off, beside what stops it: Solemnity, Tatterkite.)
  items.push({ label: 'Add a counter', children: _cardMenuCounterTypes(p).map(c => {
    const stop = Battlefield.counterStop(permId, c.type);
    return { label: c.label, hint: stop ? stop.by : '', off: stop ? _counterStopText(stop) : '', run: () => modifyCounter(permId, c.type, 1) };
  }) });
  const present = Object.entries(p.counters || {}).filter(([, n]) => n > 0);
  if (present.length) {
    items.push({ label: 'Remove a counter', children: present.map(([type, n]) => (
      { label: type.charAt(0).toUpperCase() + type.slice(1), hint: 'x' + n, run: () => modifyCounter(permId, type, -1) }
    )) });
  }

  // What the timestamp panel offers for this card, offered here too.
  sep();
  if (fs) {
    const n = Battlefield.extractTriggeredAbilities(fs.abilities || []).length
            + Battlefield.extractActivatedAbilities(fs.abilities || []).length;
    if (n) items.push({ label: 'Abilities (' + n + ')', run: () => openAbilityPopup(permId) });
  }
  const eff = getEffectInfo(permId, fs);
  if (eff.hasCopyToken) items.push({ label: 'Choose what it copies', run: () => openCopyModal(permId) });
  if (eff.hasText && eff.textChangeType !== 'volrath_text') items.push({ label: 'Edit text change', run: () => openTextChangeModal(permId) });
  if (eff.hasExchangeControl) items.push({ label: 'Exchange control', run: () => openExchangeControlModal(permId) });
  const notCopyCard = !_isNonTokenCopyCard(p);
  if (p.hasMutate && notCopyCard) items.push({ label: 'Mutate', run: () => openMutateModal(permId) });
  const stack = Battlefield.getStack(permId);
  if (stack && stack.filter(id => Battlefield.getPermById(id)).length >= 2) items.push({ label: 'Remove from mutate stack', run: () => removeMutate(permId) });
  if (p.hasBestow && notCopyCard) items.push({ label: 'Bestow', run: () => openBestowModal(permId) });
  if (Battlefield.getBestowTarget(permId)) items.push({ label: 'Remove bestow', run: () => removeBestow(permId) });

  items.push({ label: 'Stickers...', run: () => openStickerModal(permId) });

  sep();
  items.push(remove);
  return items;
}

function closeCardMenu() {
  const menu = document.getElementById('card-menu');
  if (!menu) return false;
  if (menu._close) {
    document.removeEventListener('click', menu._close, true);
    document.removeEventListener('contextmenu', menu._close, true);
  }
  menu.remove();
  _cardMenuActions = [];
  return true;
}

function _cardMenuClamp(menu, x, y) {
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - w - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - h - 8)) + 'px';
}

function openCardMenu(event, permId) {
  closeCardMenu();
  const perm = Battlefield.getPermById(permId);
  if (!perm) return;
  if (Battlefield.inspectedId !== permId) selectInspected(permId);

  _cardMenuActions = [];
  const renderItem = (it) => {
    if (it.sep) return '<div class="card-menu-sep"></div>';
    if (it.children) {
      return `<div class="card-menu-group">
        <button class="card-menu-item card-menu-parent" onclick="_cardMenuToggleGroup(this)" aria-expanded="false">
          <span class="card-menu-label">${escapeHtml(it.label)}</span><span class="card-menu-key">More</span>
        </button>
        <div class="card-menu-sub">${it.children.map(renderItem).join('')}</div>
      </div>`;
    }
    const i = _cardMenuActions.push(it.run) - 1;
    return `<button class="card-menu-item${it.danger ? ' card-menu-danger' : ''}" onclick="_cardMenuRun(${i})"${it.off ? ` disabled title="${escapeAttr(it.off)}"` : ''}>
      <span class="card-menu-label">${escapeHtml(it.label)}${it.hint ? `<span class="card-menu-hint">${escapeHtml(it.hint)}</span>` : ''}</span>${it.key ? `<kbd class="card-menu-key">${escapeHtml(it.key)}</kbd>` : ''}
    </button>`;
  };

  const menu = document.createElement('div');
  menu.id = 'card-menu';
  menu.className = 'card-menu';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `<div class="card-menu-title">${escapeHtml(perm.name)}${perm.label ? ' ' + escapeHtml(perm.label) : ''}</div>`
    + buildCardMenuItems(permId).map(renderItem).join('');
  document.body.appendChild(menu);
  menu._x = event.clientX;
  menu._y = event.clientY;
  _cardMenuClamp(menu, menu._x, menu._y);

  menu._close = (e) => { if (!menu.contains(e.target)) closeCardMenu(); };
  setTimeout(() => {
    if (!menu.isConnected) return;
    document.addEventListener('click', menu._close, true);
    document.addEventListener('contextmenu', menu._close, true);
  }, 0);
}

function _cardMenuToggleGroup(btn) {
  const group = btn.closest('.card-menu-group');
  const open = group.classList.toggle('open');
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  btn.querySelector('.card-menu-key').textContent = open ? 'Less' : 'More';
  const menu = document.getElementById('card-menu');
  if (menu) _cardMenuClamp(menu, menu._x, menu._y);
}

function _cardMenuRun(i) {
  const run = _cardMenuActions[i];
  closeCardMenu();
  if (run) run();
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
