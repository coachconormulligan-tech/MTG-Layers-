/* ui-zones.js — the zones, shown where the battlefield is.

   The dropdown over the players names the zone the grid shows and lists the five of them; the player tabs under it say whose. Exile
   is one zone for everybody (CR 400.1): it shows the same cards whichever player is open, each marked with its owner. Each zone is
   shown as cards like the battlefield's own: pressing one selects it, the Layer Inspector shows its layers, and its menu holds what
   can be done with it. A search adds to the zone showing, a card the open player owns.
   Emblems are in the command zone (CR 114.1); of a library only the top card is known.
   No game logic: every action calls a Battlefield method.

   A zone card is named by a key, the same as in the target lists (cards-targeting.js):
   "gy:<playerId>:<index>", "ex:<entryId>", "cz:<playerId>:<index>" (a commander), "lib:<playerId>".
   An emblem is a pseudo-permanent, so its key is its id. */

/* [KEY: ZONE-VIEW] */
const ZONE_NAMES = [['battlefield', 'Battlefield'], ['graveyard', 'Graveyard'], ['exile', 'Exile'], ['command', 'Command zone'], ['library', 'Library']];
let _zoneView = 'battlefield';
let _zoneSel = null;          // the selected zone card: { key, card }

/* The card a key names: { key, zone, card, ownerId, index, entry, commander }, or null. */
function zoneRef(key) {
  let m;
  if ((m = /^gy:(.+):(\d+)$/.exec(key || ''))) {
    const index = +m[2], card = ((Battlefield.getPlayer(m[1]) || {}).graveyard || [])[index];
    return card ? { key, zone: 'graveyard', card, ownerId: m[1], index } : null;
  }
  if ((m = /^cz:(.+):(\d+)$/.exec(key || ''))) {
    const index = +m[2], commander = ((Battlefield.getPlayer(m[1]) || {}).commanders || [])[index];
    return commander ? { key, zone: 'command', card: commander.card, ownerId: m[1], index, commander } : null;
  }
  if ((m = /^lib:(.+)$/.exec(key || ''))) {
    const card = Battlefield.getLibraryTop(m[1]);
    return card ? { key, zone: 'library', card, ownerId: m[1] } : null;
  }
  if ((m = /^ex:(.+)$/.exec(key || ''))) {
    const entry = Battlefield.exile.find(e => e.id === m[1]);
    return entry ? { key, zone: 'exile', card: entry.card, ownerId: entry.owner, entry } : null;
  }
  return null;
}

/* The keys of the cards shown in a zone with a player open, in the order they are shown (a graveyard and exile from the newest). */
function _zoneKeys(zone, playerId) {
  const pl = Battlefield.getPlayer(playerId);
  if (!pl) return [];
  if (zone === 'graveyard') return (pl.graveyard || []).map((_, i) => `gy:${playerId}:${i}`).reverse();
  if (zone === 'exile') return Battlefield.exile.map(e => 'ex:' + e.id).reverse();
  if (zone === 'command') return [...(pl.commanders || []).map((_, i) => `cz:${playerId}:${i}`), ...(pl.emblems || []).map(e => e.permId),
    ...Battlefield.permanents.filter(p => p.commandKind && p.owner === playerId).map(p => p.id)];
  if (zone === 'library') return pl.libraryTop ? ['lib:' + playerId] : [];
  return [];
}

/* The zone and the player where a card is shown, from its key or a permanent's id: { zone, playerId }, or null. (Exile is shown with
   any player open, so the open one will do.) */
function placeOfCard(key) {
  const ref = zoneRef(key);
  if (ref) return { zone: ref.zone, playerId: ref.zone === 'exile' ? Battlefield.activePlayerId : ref.ownerId };
  const p = Battlefield.getPermById(key);
  if (!p || p.isGraveyardSource) return null;
  if (p.isEmblem) return { zone: 'command', playerId: p.owner };
  return { zone: 'battlefield', playerId: Battlefield.getAllFinalStates().get(p.id)?.controller || p.owner || 'player_0' };
}

function zoneSelection() {
  if (!_zoneSel) return null;
  const ref = Battlefield.inspectedId ? null : zoneRef(_zoneSel.key);
  if (ref && ref.card === _zoneSel.card) return ref;
  _zoneSel = null;
  return null;
}

function selectZoneCard(key) {
  const ref = zoneRef(key);
  if (ref) selectInspected(null, { key, card: ref.card });
}

/* [KEY: ZONE-PICKER] the dropdown of the five zones */
let _zonePickerOpen = false;

function renderZonePicker() {
  const el = document.getElementById('zone-picker');
  if (!el) return;
  const row = ([zone, label]) => `<button class="zone-row" role="menuitemradio" data-zone="${zone}" aria-checked="${zone === _zoneView}" onclick="showZone('${zone}')">
      <span>${label}</span>${zone === _zoneView ? uiIcon('check') : ''}</button>`;
  drawInto(el, `<button class="zone-btn" aria-haspopup="menu" aria-expanded="${_zonePickerOpen}" aria-controls="zone-list" onclick="toggleZonePicker()">
      <span>${ZONE_NAMES.find(z => z[0] === _zoneView)[1]}</span>${uiIcon('chevron')}</button>
    <div class="zone-list" id="zone-list" role="menu" aria-label="Zones"${_zonePickerOpen ? '' : ' hidden'}>${_zonePickerOpen ? ZONE_NAMES.map(row).join('') : ''}</div>`);
}

function toggleZonePicker(open = !_zonePickerOpen) {
  if (open === _zonePickerOpen) return;
  const el = document.getElementById('zone-picker'), focused = el.contains(document.activeElement);
  _zonePickerOpen = open;
  renderZonePicker();
  if (focused) el.querySelector(open ? '[aria-checked="true"]' : '.zone-btn').focus({ preventScroll: true });
  refreshTargetPick();
}

document.addEventListener('pointerdown', (e) => { if (_zonePickerOpen && !e.target.closest('#zone-picker')) toggleZonePicker(false); }, true);
document.addEventListener('keydown', (e) => {
  const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  const inPicker = !!e.target.closest && !!e.target.closest('#zone-picker');
  if (_zonePickerOpen && e.key === 'Escape') { stop(); toggleZonePicker(false); return; }
  if (_zonePickerOpen && e.key === 'Tab') { toggleZonePicker(false); return; }
  if (!inPicker || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  stop();
  if (!_zonePickerOpen) { toggleZonePicker(true); return; }
  const rows = [...document.querySelectorAll('.zone-row')], at = rows.indexOf(document.activeElement);
  const to = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : at < 0 ? rows.findIndex(r => r.dataset.zone === _zoneView) : at + (e.key === 'ArrowDown' ? 1 : -1);
  if (rows[to]) rows[to].focus();
}, true);

/* Show a zone in the grid. */
function showZone(zone) {
  toggleZonePicker(false);
  if (zone === _zoneView) return;
  _zoneView = zone;
  renderZonePicker();
  renderBattlefield();
  syncSearchPlace();
  refreshTargetPick();
  refreshCardDrag();
}

/* Back to what was showing before a pick or a drag opened another zone or player: `at` is what boardPlace() gave then. */
function boardPlace() { return { y: boardScroller().scrollTop, zone: _zoneView, player: Battlefield.activePlayerId, inspected: Battlefield.inspectedId }; }

function returnToPlace(at) {
  if (at.zone === _zoneView && at.player === Battlefield.activePlayerId) return;
  if (Battlefield.getPlayer(at.player)) Battlefield.activePlayerId = at.player;
  if (Battlefield.getPermById(at.inspected)) Battlefield.inspectedId = at.inspected;
  _zoneView = at.zone;
  _doRenderAll();
  if (isPhoneLayout()) boardScroller().scrollTop = at.y;
}

function _addCardTile() {
  const text = { command: 'Add a commander, emblem or plane', library: Battlefield.getLibraryTop(Battlefield.activePlayerId) ? 'Change the top card' : 'Set the top card' }[_zoneView] || 'Add a card';
  return `<button class="bf-add-card" onclick="startCardSearch()">${uiIcon('plus')}<span>${text}</span></button>`;
}

/* The zone showing, into the battlefield's grid (from renderBattlefield). */
function renderZoneCards(container) {
  const states = Battlefield.getAllFinalStates();
  drawCards(container, _zoneKeys(_zoneView, Battlefield.activePlayerId).map(key => {
    const ref = zoneRef(key);
    if (ref) return _zoneCardHtml(ref);
    const emblem = Battlefield.getPermById(key);
    const text = emblem && !emblem.imageUri ? `<div class="bf-emblem-text">${symbolsHtml(escapeHtml(emblem.oracleText)).replace(/\n/g, '<br>')}</div>` : '';
    return emblem ? _zoneCardShell(key, emblem, '', key === Battlefield.inspectedId, text + `<div class="bf-card-token-badge">${_emblemWord(emblem)}</div>`) : '';
  }).join('') + _addCardTile(), _gridPlace());
  applyLiveBackgrounds();
}

function _zoneCardShell(key, p, cls, selected, inner, live = '') {
  const src = live.includes('data-src=') ? p.imageUri.replace('/small/', '/normal/') : _bfCardImage(p.imageUri);
  return `<div class="bf-card ${selected ? 'bf-card-selected' : ''} ${cls}" data-id="${escapeAttr(key)}" onclick="pressCard(event, this.dataset.id)" oncontextmenu="cardContextMenu(event, this.dataset.id)">
      ${p.imageUri ? `<img src="${src}" alt="${escapeAttr(p.name)}" class="bf-card-img" draggable="false" decoding="sync">` : `<div class="bf-card-no-img"><span>${escapeHtml(p.name)}</span></div>`}
      <div class="bf-card-overlay">${live}</div>
      ${inner}
    </div>`;
}

/* The picture of an emblem an ability gave ("Elspeth, Sun's Champion Emblem" is a card on Scryfall), asked for once a visit; without one its text is
   shown. Kept out of the saved board, so that its arrival is no step for Undo. */
const _emblemPictures = new Map();
function drawEmblemPictures() {
  for (const p of Battlefield.permanents) {
    if (!p.isEmblem || p.isGraveyardSource || p.imageUri) continue;
    if (_emblemPictures.has(p.name)) { p.imageUri = _emblemPictures.get(p.name); continue; }
    _emblemPictures.set(p.name, '');
    fetch(`https://api.scryfall.com/cards/named?exact=${encodeURIComponent(p.name)}`).then(r => r.ok ? r.json() : null).then(card => {
      const url = card && /\bEmblem\b/.test(card.type_line || '') && ((card.image_uris || (card.card_faces || [{}])[0].image_uris || {}).normal);
      if (url) { _emblemPictures.set(p.name, url); renderAll(); }
    }).catch(() => _emblemPictures.delete(p.name));   // (No connection: asked again when it is next drawn.)
  }
}

function _isCommanderOnBattlefield(c) {
  return c.linkedPermId ? Battlefield.permanents.some(p => p.id === c.linkedPermId) : Battlefield.permanents.some(p => !p.isManualEffect && p.name === c.name);
}

function zoneCardState(ref) { return computeZoneCardState(ref.card, ref.zone === 'command' ? 'commander' : ref.zone, ref.ownerId); }

function _zoneCardHtml(ref) {
  const p = createPermanent(ref.card, 0);   // for its image and its live text only
  p.id = ref.key;
  p.stickers = ref.card.stickers;
  const down = !!(ref.entry && ref.entry.isFaceDown);
  const away = !!ref.commander && _isCommanderOnBattlefield(ref.commander);
  const fs = down || away ? null : zoneCardState(ref).final;
  const live = fs ? renderLivePatches(p, fs) : '';
  const badge = (cls, text) => `<div class="bf-card-${cls}-badge">${escapeHtml(text)}</div>`;
  let inner = '';
  if (ref.zone === 'graveyard' && ref.index === Battlefield.getGraveyardCount(ref.ownerId) - 1 && ref.index > 0) inner += badge('token', 'Top');
  if (down) inner += badge('facedown', 'Face down');
  else inner += cardStickersHtml(p, fs);
  if (ref.entry) {
    const by = ref.entry.exiledWithId && Battlefield.getPermById(ref.entry.exiledWithId);
    if (by) inner += badge('copy', 'With ' + by.name + (by.label ? ' ' + by.label : ''));
    inner += renderBfCounterBadges(ref.entry);
    if (Battlefield.players.length > 1) inner += badge('owner', Battlefield.getPlayerName(ref.ownerId));
  }
  if (away) inner += badge('token', 'On the battlefield');
  else if (ref.commander && ref.commander.castCount) inner += badge('token', 'Cast ' + ref.commander.castCount + (ref.commander.castCount === 1 ? ' time' : ' times'));
  const cls = [_cardIsSideways(p) ? 'bf-card-sideways' : '', down ? 'bf-card-facedown' : '', away ? 'bf-card-away' : ''].join(' ');
  return _zoneCardShell(ref.key, p, cls, !!zoneSelection() && _zoneSel.key === ref.key, inner, live);
}
/* [END: ZONE-VIEW] */

/* [KEY: ZONE-MOVES] */
function _zoneCommit() { Battlefield._invalidate(); _bfCommit(); }   // (addCommander and the cast count do not invalidate)

/* A card put into a zone of a player. Stickers stay on a card in a public zone and are lost in a library (CR 123.5). */
function _putIntoZone(zone, card, playerId) {
  if (zone === 'graveyard') Battlefield.addToGraveyard(playerId, card);
  else if (zone === 'exile') Battlefield.addToExile(card, { owner: playerId });
  else if (zone === 'library') Battlefield.setLibraryTop(playerId, card.stickers ? Object.assign({}, card, { stickers: undefined }) : card);
}

function _takeFromZone(ref) {
  if (ref.zone === 'graveyard') Battlefield.removeFromGraveyard(ref.ownerId, ref.index);
  else if (ref.zone === 'exile') Battlefield.removeFromExile(ref.entry.id);
  else if (ref.zone === 'library') Battlefield.setLibraryTop(ref.ownerId, null);
  else if (ref.zone === 'command') Battlefield.removeCommander(ref.index);
}

function removeZoneCard(key) {
  const ref = zoneRef(key);
  if (!ref) return;
  _takeFromZone(ref);
  _zoneCommit();
}

function moveZoneCard(key, zone) {
  const ref = zoneRef(key);
  if (!ref) return;
  if (zone === 'battlefield') { putZoneCardOnBattlefield(key); return; }
  _takeFromZone(ref);
  _putIntoZone(zone, ref.card, ref.ownerId);
  _zoneCommit();
}

/* The open player puts it there or casts it, so they control it; whose card it is does not change (a card of another player in exile). */
function putZoneCardOnBattlefield(key) {
  const ref = zoneRef(key);
  if (!ref) return;
  const by = Battlefield.activePlayerId;
  const arrived = (perm) => {
    if (!perm) return;
    Battlefield.inspectedId = perm.id;
    showZone('battlefield');
    _zoneCommit();
  };
  if (ref.commander) { arrived(Battlefield.putCommanderOnBattlefield(ref.index)); return; }
  addCardToBattlefield(ref.card, (perm) => {
    const still = zoneRef(key);
    if (still && still.card === ref.card) _takeFromZone(still);
    if (ref.card.stickers) perm.stickers = ref.card.stickers.map(s => Object.assign({}, s));
    if (ref.ownerId !== by && Battlefield.getPlayer(ref.ownerId)) {
      perm.owner = ref.ownerId;
      perm.controller = perm._enteredUnderControlOf = by;
      for (const e of Battlefield.effects) if (e.sourceId === perm.id) e.ownerId = ref.ownerId;
    }
    arrived(perm);
  });
}

function _returnFromGraveyard(ref, how) {
  const perm = Battlefield.returnEnchantmentFromGraveyard(ref.ownerId, ref.index, how);
  if (!perm) return;
  Battlefield.inspectedId = perm.id;
  showZone('battlefield');
  _zoneCommit();
  if (how.attached) askChoices(perm.id);
}

/* The zones a permanent or spell can be moved to. A token ceases to exist (CR 111.7), a fired ability is no card, and a commander
   goes back to the command zone. */
function zonesForPerm(p) {
  if (!p || p.isToken || p.isManualEffect || p.isEmblem || !p.scryfallData) return [];
  return Battlefield.isCommander(p.id) ? ['command'] : ['graveyard', 'exile', 'library'];
}

function movePermToZone(permId, zone) {
  const p = Battlefield.getPermById(permId);
  if (!zonesForPerm(p).includes(zone)) return;
  // (Every card of a merged permanent goes there with it, CR 729.3; the top one last. A token in it ceases to exist.)
  const stack = Battlefield.getStack(permId) || [permId];
  for (const part of [...stack].reverse().map(id => Battlefield.getPermById(id)).filter(Boolean)) {
    Battlefield.removePermanent(part.id);
    if (!zonesForPerm(part).includes(zone)) continue;
    const card = Object.assign({}, part.scryfallData);
    delete card.stickers;
    if (part.stickers && part.stickers.length) card.stickers = part.stickers.map(s => Object.assign({}, s));
    _putIntoZone(zone, card, part.owner || 'player_0');
  }
  _zoneCommit();
}

function _zoneName(zone) { return { battlefield: 'Battlefield', graveyard: 'Graveyard', exile: 'Exile', library: 'Top of library', command: 'Command zone' }[zone]; }

function _changeExile(id, fn) { fn(Battlefield.exile.find(e => e.id === id)); _zoneCommit(); }
/* [END: ZONE-MOVES] */

/* [KEY: ZONE-MENU] A zone card's menu (openCardMenu, ui-card-menu.js) */
function buildZoneMenuItems(key) {
  const ref = zoneRef(key);
  if (!ref) return [];
  const { entry, commander } = ref;
  const items = [];
  const sep = () => { if (items.length && !items[items.length - 1].sep) items.push({ sep: true }); };
  const down = !!(entry && entry.isFaceDown);

  if (!commander || !_isCommanderOnBattlefield(commander)) {
    const isSpell = /\b(?:instant|sorcery)\b/i.test((ref.card.card_faces ? ref.card.card_faces[0].type_line : ref.card.type_line) || '');
    items.push({ label: isSpell ? 'Cast it' : 'Put onto the battlefield', run: () => putZoneCardOnBattlefield(key) });
  }
  if (commander) {
    items.push({ label: 'Times cast', value: commander.castCount || 0, step: (by) => { Battlefield.modifyCommanderCast(ref.index, by); _zoneCommit(); } });
    if (!_isCommanderOnBattlefield(commander) && !isPhoneLayout()) items.push(..._eminenceItems(ref));   // (on a phone in its details, as every ability)
  } else {
    items.push({ label: 'Move to', children: ['graveyard', 'exile', 'library'].filter(z => z !== ref.zone).map(z => ({ label: _zoneName(z), run: () => moveZoneCard(key, z) })) });
  }
  // (Takklemaggot: fired from the graveyard, where the card is once the creature has died.)
  if (ref.zone === 'graveyard' && Battlefield.returnsWhenEnchantedDies(ref.card)) items.push({ label: 'When enchanted creature dies', children: [
    { label: 'Return it attached to a creature', run: () => _returnFromGraveyard(ref, { attached: true }) },
    ...Battlefield.players.map(pl => ({ label: `${pl.name} chooses no creature`, run: () => _returnFromGraveyard(ref, { playerId: pl.id }) })),
  ] });
  if (ref.zone === 'graveyard' && ref.index < Battlefield.getGraveyardCount(ref.ownerId) - 1) items.push({ label: 'Put on top', run: () => moveZoneCard(key, 'graveyard') });

  sep();
  if (entry) {
    items.push({ label: 'Counters', hint: _counterTotal(entry.counters), run: () => openCounters(key) });
    const with_ = Battlefield.permanents.filter(p => (!p.isManualEffect || p.targetId) && !p.isGraveyardSource);
    const at = entry.exiledWithId;
    items.push({ label: 'Exiled with', hint: at ? (Battlefield.getPermById(at) || {}).name || '' : '', children: [
      { label: 'Nothing', on: at ? undefined : true, run: () => _changeExile(entry.id, () => Battlefield.setExileTag(entry.id, null)) },
      ...with_.map(p => ({ label: p.name + (p.label ? ' ' + p.label : ''), on: at === p.id ? true : undefined, run: () => _changeExile(entry.id, () => Battlefield.setExileTag(entry.id, p.id)) })),
    ] });
    if (Battlefield.players.length > 1) items.push({ label: 'Owner', hint: Battlefield.getPlayerName(entry.owner), children: Battlefield.players.map(pl => (
      { label: pl.name, on: entry.owner === pl.id ? true : undefined, run: () => _changeExile(entry.id, () => Battlefield.setExileOwner(entry.id, pl.id)) })) });
    items.push({ label: down ? 'Turn face up' : 'Turn face down', run: () => _changeExile(entry.id, () => Battlefield.setExileFaceDown(entry.id, !down)) });
  }
  if ((ref.zone === 'graveyard' || entry) && !down) items.push({ label: 'Stickers', run: () => openZoneStickerModal(ref.zone, entry ? entry.id : ref.ownerId, ref.index) });

  sep();
  items.push({ label: 'Remove', danger: true, run: () => removeZoneCard(key) });
  return items;
}

/* The eminence abilities of a commander in the command zone (on the battlefield they are its ordinary abilities). */
function _eminenceItems(ref) {
  const face = ref.card.card_faces ? ref.card.card_faces[0] : ref.card;
  const sourceId = 'cmdzone_' + ref.index;
  return extractAbilities(face.oracle_text || ref.card.oracle_text || '').map((text, ai) => {
    if (!/in the command zone or on the battlefield/i.test(text)) return null;
    const plain = [_stripAbilityWord(text)];
    const [t] = Battlefield.extractTriggeredAbilities(plain), [a] = Battlefield.extractActivatedAbilities(plain);
    if (!t && !a) return null;   // (a static one just applies)
    const count = t ? Battlefield.getTriggerCount(sourceId, ai) : Battlefield.getActivateCount(sourceId, ai);
    const limit = t ? t.triggerLimit : a.activateLimit;
    return { label: t ? 'Trigger eminence' : 'Activate eminence', hint: capitalizeFirst((t || a).effectText), off: limit != null && count >= limit ? 'Already used this turn.' : '',
      text, isTrigger: !!t, run: () => fireCommandZoneAbility(ref.index, ai, t ? 'trigger' : 'activated') };
  }).filter(Boolean);
}

/* Fire an eminence ability from a commander in the command zone. */
function fireCommandZoneAbility(commanderIdx, abilityIdx, kind) {
  const commander = Battlefield.commanders[commanderIdx];
  if (!commander) return;
  const face = commander.card.card_faces ? commander.card.card_faces[0] : commander.card;
  const abilityText = extractAbilities(face.oracle_text || commander.card.oracle_text || '')[abilityIdx];
  if (!abilityText) return;
  // Strip ability word prefix (e.g. "Eminence — ") so extract functions see "Whenever..."
  const strippedText = _stripAbilityWord(abilityText);
  const extractFn = kind === 'trigger' ? Battlefield.extractTriggeredAbilities : Battlefield.extractActivatedAbilities;
  const extracted = extractFn([strippedText]);
  if (extracted.length === 0) return;
  const pseudo = Battlefield.addCommandZoneAbility(commanderIdx, abilityIdx, extracted[0].effectText, abilityText, kind, Battlefield.getAllFinalStates());
  Battlefield._invalidate();
  _finishFire(pseudo);
}

/* An emblem's menu, and a dungeon's (its rooms): its triggered and activated abilities, fired exactly as a permanent's are, the emblem being the ability's source
   (CR 113.7, 114.4), so its controller is the player who owns the emblem. */
function buildEmblemMenuItems(p, firesOnly) {
  const fs = Battlefield.getAllFinalStates().get(p.id);
  const abilities = (fs && fs.abilities) || [];
  const fire = (ab, isTrigger) => {
    const count = isTrigger ? Battlefield.getTriggerCount(p.id, ab.index) : Battlefield.getActivateCount(p.id, ab.index);
    const limit = isTrigger ? ab.triggerLimit : ab.activateLimit;
    // (A dungeon's room goes by its name: "Arena", "Goad target creature.")
    const room = ab.printed && ab.printed.split(/\s*\u2014\s*/);
    const text = ab.printed || abilities[ab.index];
    if (room) return { label: room[0], hint: room.slice(1).join(' \u2014 '), wide: true, text, isTrigger, run: () => fireTriggeredAbility(p.id, ab.index) };
    return { label: isTrigger ? 'Trigger' : 'Activate', hint: _replaceYouControl(ab.fullText, p.id), off: limit != null && count >= limit ? 'Already used this turn.' : '',
      text, isTrigger, run: () => (isTrigger ? fireTriggeredAbility : fireActivatedAbility)(p.id, ab.index) };
  };
  const items = isPhoneLayout() && !firesOnly ? [] : [...Battlefield.triggersOf(p.id, abilities).map(t => fire(t, true)), ...Battlefield.extractActivatedAbilities(abilities).map(a => fire(a, false))];
  if (firesOnly) return items;
  if (items.length) items.push({ sep: true });
  if (p.commandKind) {
    items.push({ label: 'Counters', hint: _counterTotal(p.counters), run: () => openCounters(p.id) }, { sep: true });
    items.push({ label: 'Remove', danger: true, run: () => removePermanent(p.id) });
    return items;
  }
  items.push({ label: 'Remove', danger: true, run: () => {
    const pl = Battlefield.players.find(x => (x.emblems || []).some(e => e.permId === p.id));
    const was = Battlefield.activePlayerId;
    if (!pl) return;
    Battlefield.activePlayerId = pl.id;   // (removeEmblem reads the open player's)
    Battlefield.removeEmblem(pl.emblems.findIndex(e => e.permId === p.id));
    Battlefield.activePlayerId = was;
    if (Battlefield.inspectedId === p.id) Battlefield.inspectedId = null;
    _zoneCommit();
  } });
  return items;
}
/* [END: ZONE-MENU] */

/* [KEY: ZONE-SEARCH] Where the card search adds to: the zone showing */
const _SEARCH_PLACES = {
  battlefield: { text: 'Add a card to the battlefield' },
  graveyard: { text: 'Add a card to the graveyard', add: (card) => _putIntoZone('graveyard', card, Battlefield.activePlayerId) },
  exile: { text: 'Add a card to exile', add: (card) => _putIntoZone('exile', card, Battlefield.activePlayerId) },
  library: { text: 'Set the top card of the library', add: (card) => _putIntoZone('library', card, Battlefield.activePlayerId) },
  // is:commander covers legendary creatures, the "can be your commander" cards, and oddities like Grist, the Hunger Tide.
  command: { text: 'Add to the command zone', query: (q) => `(${q}) (is:commander or t:emblem or t:dungeon or layout:planar or t:vanguard or t:scheme or t:conspiracy)`,
    add: (card) => _commandCardKind(card) ? Battlefield.addPermanent(card) : /\bemblem\b/i.test(card.type_line || '') || _dungeonFace(card) ? Battlefield.addEmblem(card) : Battlefield.addCommander(card) },
};

function searchPlace() { return _SEARCH_PLACES[_zoneView]; }

function syncSearchPlace() {
  const input = document.getElementById('card-search-input');
  if (!input || input.placeholder === searchPlace().text) return;
  const had = !!input.placeholder;
  input.placeholder = searchPlace().text;
  input.setAttribute('aria-label', searchPlace().text);
  document.getElementById('search-token-row').hidden = !!searchPlace().add;
  if (had) closeSearch();
}

/* The "Add a card" tile: to the search box, which on a phone opens over the board and is gone once a card is chosen. */
function startCardSearch() {
  if (isPhoneLayout()) showPhoneView('search');
  document.getElementById('card-search-input').focus({ preventScroll: true });
}

function addCardFromSearch(card) {
  const place = searchPlace();
  if (place.add) {
    const keys = () => _zoneKeys(_zoneView, Battlefield.activePlayerId), before = keys();
    place.add(card);
    closeSearch();
    _zoneCommit();
    noteNewCard(keys().find(k => !before.includes(k)) || keys()[0]);
  }
  else addCardToBattlefield(card);
  if (isPhoneLayout()) showPhoneView('board');
}
/* [END: ZONE-SEARCH] */
