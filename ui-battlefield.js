/* Global toggle: hide triggered/activated ability pseudo-permanents from the battlefield */
let _hideAbilityPseudoPerms = false;
function toggleHideAbilityPerms() {
  _hideAbilityPseudoPerms = !_hideAbilityPseudoPerms;
  // If the currently-inspected perm is now hidden, deselect it
  if (_hideAbilityPseudoPerms && Battlefield.inspectedId) {
    const p = Battlefield.permanents.find(x => x.id === Battlefield.inspectedId);
    if (p && (p.isTriggeredAbility || p.isActivatedAbility)) Battlefield.inspectedId = null;
  }
  renderAll();
}

// View settings, kept per browser (not part of a board): live text on cards, and card width

const LIVE_TEXT_KEY = 'layer-inspector-live-text';
const CARD_SIZE_DEFAULT = 130, CARD_SIZE_MIN = 100;
const CARD_RATIO = 680 / 488;        // Scryfall's image: height by width
let _liveTextOn = true;
let _bfCardSize = CARD_SIZE_DEFAULT;
let _bfCardChosen = { wide: 0, phone: 0 };     // what the slider was set to in this browser, for each layout (0: never)
const _cardSizeKey = (layout) => layout === 'phone' ? 'layer-inspector-card-size-phone' : 'layer-inspector-card-size';
try {
  _liveTextOn = localStorage.getItem(LIVE_TEXT_KEY) !== 'off';
  for (const layout of ['wide', 'phone']) _bfCardChosen[layout] = parseInt(localStorage.getItem(_cardSizeKey(layout))) || 0;
} catch (e) { /* storage blocked: defaults */ }

// The "Silver border" switch is a rule of the game, not a view setting: part of the board and an undo step.
function toggleSilverBorder() {
  Battlefield.setSilverBorder(!Battlefield.silverBorder);
  renderAll();
}

function toggleLiveText() {
  _liveTextOn = !_liveTextOn;
  try { localStorage.setItem(LIVE_TEXT_KEY, _liveTextOn ? 'on' : 'off'); } catch (e) { /* ignore */ }
  renderBattlefield();
}

/* The widest a card can be. On a phone: whole on the screen, between the players and the foot. */
function _maxCardSize() {
  if (!isPhoneLayout()) return 300;
  let probe = document.getElementById('board-space');      // (as high as that space: styles.css)
  if (!probe) {
    probe = document.createElement('div');
    probe.id = 'board-space';
    document.body.appendChild(probe);
  }
  const wide = document.documentElement.clientWidth;
  const fit = Math.floor(Math.min(wide - 24, (probe.offsetHeight - 20) / CARD_RATIO));
  return Math.max(CARD_SIZE_MIN, Math.min(fit, wide > 600 ? 300 : 440));   // (a tablet has room for several beside each other)
}

/* Two cards beside each other on a phone, more on a tablet or a phone on its side. */
function _phoneCardSize() {
  const room = document.documentElement.clientWidth - 24, across = Math.max(2, Math.round(room / 190));
  return Math.floor((room - 10 * (across - 1)) / across);
}

/* The width cards are drawn at: the slider's, or where it was never used the usual one. */
let _bfFitAgain = 0;
function applyBfCardSize() {
  const phone = isPhoneLayout(), most = _maxCardSize(), chosen = _bfCardChosen[phone ? 'phone' : 'wide'];
  _bfCardSize = Math.min(most, Math.max(CARD_SIZE_MIN, chosen || (phone ? _phoneCardSize() : CARD_SIZE_DEFAULT)));
  const root = document.documentElement, room = root.clientWidth - 24, high = _bfCardSize * CARD_RATIO;
  const oneUp = phone && 2 * _bfCardSize + 10 > room;
  root.style.setProperty('--bf-card-w', _bfCardSize + 'px');
  root.style.setProperty('--bf-card-h', Math.round(high) + 'px');
  // On a phone a tapped card lies in its own place, so that no other card moves: as large as fits there.
  root.style.setProperty('--bf-tap-scale', !phone ? 1 : oneUp ? Math.min(1, room / high).toFixed(3) : (1 / CARD_RATIO).toFixed(3));
  root.classList.toggle('cards-one-up', oneUp);
  // The words on the cards are fitted again once the size stands still.
  clearTimeout(_bfFitAgain);
  _bfFitAgain = setTimeout(applyLiveBackgrounds, 150);
}

// While the slider moves only the width changes; on release the cards are redrawn (a large card gets the sharper image).
// On a phone the far end is "as large as they go" and the usual size "two across", whatever the screen then is.
function setBfCardSize(px, done) {
  const layout = isPhoneLayout() ? 'phone' : 'wide', at = parseInt(px) || 0;
  const size = layout === 'phone' && at >= _maxCardSize() ? 9999 : at;
  _bfCardChosen[layout] = layout === 'phone' && Math.abs(at - _phoneCardSize()) <= 3 ? 0 : size;
  applyBfCardSize();
  if (!done) return;
  try {
    if (_bfCardChosen[layout]) localStorage.setItem(_cardSizeKey(layout), String(size));
    else localStorage.removeItem(_cardSizeKey(layout));
  } catch (e) { /* ignore */ }
  renderBattlefield();
}

// Scryfall's "small" image is 146px wide: a wider card takes the "normal" one.
function _bfCardImage(uri) {
  return (uri && _bfCardSize > 150) ? uri.replace('/small/', '/normal/') : uri;
}

/* [KEY: BATTLEFIELD-UI] */
// Which cards the grid shows: they slide to their places only while this stays the same (drawCards, ui-draw.js).
function _gridPlace() { return _zoneView + '|' + Battlefield.activePlayerId; }

function renderBattlefield() {
  const container = document.getElementById('battlefield');
  // Compute final states first so Layer 2 control-changing effects are reflected in the display
  const finalStates = Battlefield.getAllFinalStates();
  // Show permanents whose computed controller (post-layers) is the active player; fall back to p.owner
  // (not p.controller) so a permanent with no active Layer 2 effect appears on its owner's board.
  const perms = Battlefield.permanents.filter(p => {
    if (p.isEmblem) return false; // emblems live in command zone, not battlefield
    if (_hideAbilityPseudoPerms && (p.isTriggeredAbility || p.isActivatedAbility)) return false;
    const ctrl = finalStates.get(p.id)?.controller || p.owner || 'player_0';
    return ctrl === Battlefield.activePlayerId;
  });

  applyBfCardSize();
  if (perms.length === 0) {
    if (_zoneView !== 'battlefield') renderZoneCards(container);
    else drawCards(container, _addCardTile(), _gridPlace());
    return;
  }

  // Pre-index effects by sourceId to avoid O(n×m) scans inside perm loops.
  const effectsBySourceId = new Map();
  const creatureTargetSourceIds = new Set();
  for (const e of Battlefield.effects) {
    if (!effectsBySourceId.has(e.sourceId)) effectsBySourceId.set(e.sourceId, []);
    effectsBySourceId.get(e.sourceId).push(e);
    if (e.requiresCreatureTarget) creatureTargetSourceIds.add(e.sourceId);
  }

  const effectsOf = (p) => effectsBySourceId.get(p.id) || [];
  // A targeted effect that is currently attached to something
  const isAttachEff = (e) => e.scope === 'targeted' && !e.selfTarget && e.targetId;

  // What the state-based actions ask of each card (cards-sba.js)
  const sbaMarks = Battlefield.judgeStateBased(finalStates).marks;

  // Determine which perms are in mutate stacks
  const stackedIds = new Set();
  for (const stack of Battlefield.mutateStacks) {
    for (const id of stack) stackedIds.add(id);
  }

  // Build render order: groups (stacks) and standalone cards, maintaining timestamp order
  // For stacks, we render them as a group at the position of the earliest card in the stack.
  const permById = new Map(perms.map(p => [p.id, p]));
  const rendered = new Set();
  const renderItems = []; // each item: { type: 'stack'|'card', stack?, perm? }

  // Group Auras/Equipment/Bestow under their attached target so they visually sit behind the
  // target card in a fan. Attacher perms are removed from the main grid.
  // What an Aura / Equipment / bestowed card is attached to (a bestow card tracks its target separately), if that is on this board
  const attachTargetOf = (p) => {
    const fs = finalStates.get(p.id);
    const subs = fs ? (fs.subtypes || []) : (p.printedSubtypes || []);
    if (!subs.includes('Aura') && !subs.includes('Equipment') && !creatureTargetSourceIds.has(p.id)) return null;
    let targetId = p.hasBestow ? (Battlefield.getBestowTarget(p.id) || null) : null;
    if (!targetId) {
      const eff = effectsOf(p).find(isAttachEff);
      targetId = eff ? eff.targetId : null;
    }
    return targetId && permById.has(targetId) && targetId !== p.id ? targetId : null;
  };
  const addAttacher = (map, targetId, p) => {
    if (!map.has(targetId)) map.set(targetId, []);
    map.get(targetId).push(p);
  };
  const attachersByTarget = new Map();
  const attacherIds = new Set();
  for (const p of perms) {
    const targetId = attachTargetOf(p);
    if (!targetId) continue;
    addAttacher(attachersByTarget, targetId, p);
    attacherIds.add(p.id);
  }
  for (const arr of attachersByTarget.values()) arr.sort((a, b) => b.timestamp - a.timestamp);

  // Ghost attachers: aura/equipment/bestow cards controlled by OTHER players that enchant/equip
  // a permanent on the active player's board. Shown faded as a visual reminder; clicking them
  // opens their Layer Inspector (they are still physically owned by another player).
  const ghostAttachersByTarget = new Map();
  for (const p of Battlefield.permanents) {
    if (p.isEmblem) continue;
    const ctrl = finalStates.get(p.id)?.controller || p.owner || 'player_0';
    if (ctrl === Battlefield.activePlayerId) continue;
    const targetId = attachTargetOf(p);
    if (targetId) addAttacher(ghostAttachersByTarget, targetId, p);
  }
  for (const arr of ghostAttachersByTarget.values()) arr.sort((a, b) => b.timestamp - a.timestamp);

  // Sort perms by timestamp ascending: earlier cards on left, later on right
  const sortedPerms = [...perms].sort((a, b) => a.timestamp - b.timestamp);

  for (const p of sortedPerms) {
    if (rendered.has(p.id)) continue;
    if (attacherIds.has(p.id)) { rendered.add(p.id); continue; }
    const stack = Battlefield.getStack(p.id);
    const stackPerms = stack ? stack.map(id => permById.get(id)).filter(Boolean) : null;
    if (stackPerms?.length >= 2) {
      // Only render the stack once (at the position of the first stack member we encounter)
      renderItems.push({ type: 'stack', stack, stackPerms });
      for (const sp of stackPerms) rendered.add(sp.id);
    } else {
      renderItems.push({ type: 'card', perm: p });
      rendered.add(p.id);
    }
  }

  function renderCardDiv(p) {
    const isSelected = p.id === Battlefield.inspectedId;
    const _cardFs = finalStates.get(p.id);
    const isCreature = _cardFs ? _cardFs.types.includes('Creature') : p.printedTypes.includes('Creature');
    const sbaReasons = sbaMarks.get(p.id) || [];
    const hasSBA = sbaReasons.length > 0;
    // Live text is cut from Scryfall's "normal" image, so a card that has any is
    // drawn with that same image: the patch and the card are then the same pixels.
    // (A copy is drawn as the card it copies.)
    const _as = copyFaceOf(p, _cardFs) || { perm: p, state: _cardFs }, _uri = _as.perm.imageUri;
    const _live = renderLivePatches(_as.perm, _as.state);
    const _imgSrc = (_uri && _live.includes('data-src=')) ? _uri.replace('/small/', '/normal/') : _bfCardImage(_uri);
    return `
    <div class="bf-card ${isSelected ? 'bf-card-selected' : ''} ${hasSBA ? 'bf-card-sba' : ''} ${(p.isManualEffect || p.isSpell) ? 'bf-card-spell' : ''} ${p.tapped ? 'bf-card-tapped' : ''} ${_cardIsSideways(_as.perm) ? 'bf-card-sideways' : ''} ${p.isFaceDown ? 'bf-card-facedown' : ''} ${p.phasedOut ? 'bf-card-phased' : ''}" data-id="${p.id}" data-sba="${sbaReasons.join(',')}" onclick="pressCard(event, '${p.id}')" oncontextmenu="cardContextMenu(event, '${p.id}')">
      ${_uri ? `<img src="${_imgSrc}" alt="${escapeAttr(_as.perm.name)}" class="bf-card-img${_liveFlipped(_as.perm) ? ' bf-card-img-turned' : ''}" draggable="false" decoding="sync">` : `<div class="bf-card-no-img"><span>${escapeHtml(p.name)}</span></div>`}
      ${p.label ? `<div class="bf-card-label" aria-hidden="true">${escapeHtml(p.label)}</div>` : ''}
      <div class="bf-card-overlay">${_live}</div>
      ${p._isEnchantPlayer && p._enchantedPlayerId ? `<div class="bf-card-spell-badge bf-card-enchant-player-badge">Enchanting: ${escapeHtml(Battlefield.getPlayerName(p._enchantedPlayerId))}</div>` : ''}
      ${Battlefield.roomOf(p.id) ? (() => {
        const room = Battlefield.roomOf(p.id), unlockedCount = room.locked.filter(l => !l).length;
        return `<button class="bf-room-btn bf-room-popup-btn"
          onclick="event.stopPropagation(); openDualOptionsPopup('${p.id}')"
          title="Room options — ${unlockedCount}/${room.faces.length} unlocked"
        >Rooms ${unlockedCount}/${room.faces.length}</button>`;
      })() : ''}
      ${isCreature && !p.isManualEffect && !p.isSpell && (p.traits || []).includes('Attacking') ? renderAttackedPlayerSelect(p) : ''}
      ${isCreature && !p.isManualEffect && !p.isSpell && (p.traits || []).includes('Blocking') ? renderBlockedAttackerSelect(p) : ''}
      ${p.isToken ? '<div class="bf-card-token-badge">Token</div>' : ''}
      ${_cardFs?.copySource ? '<div class="bf-card-copy-badge">Copy</div>' : ''}
      ${(p.isSpell || (p.isManualEffect && !p.isTriggeredAbility && !p.isActivatedAbility)) ? '<div class="bf-card-spell-badge">Spell</div>' : ''}
      ${p.isTriggeredAbility ? '<div class="bf-card-spell-badge bf-card-trigger-badge">Trigger</div>' : ''}
      ${p._isCrewEffect ? '<div class="bf-card-spell-badge bf-card-crew-badge">Crewed</div>' : p._isSaddleEffect ? '<div class="bf-card-spell-badge bf-card-saddle-badge">Saddled</div>' : p.isActivatedAbility ? '<div class="bf-card-spell-badge bf-card-activated-badge">Activated</div>' : ''}
      ${Battlefield.isCommander(p.id) ? '<div class="bf-card-commander-badge">Commander</div>' : ''}
      ${p.classLevel && p._classLevelThresholds ? `<div class="bf-card-class-badge">Level ${p.classLevel}</div>` : ''}
      ${p.isFaceDown ? `<div class="bf-card-facedown-badge">${p.faceDownMode === 'cloak' ? 'Cloaked' : p.faceDownMode === 'disguise' ? 'Disguised' : p.faceDownMode === 'manifest' ? 'Manifested' : p.faceDownMode === 'plain' ? 'Face down' : 'Morph'}</div>` : ''}
      ${cardStickersHtml(p, _cardFs)}
      ${p.phasedOut ? `<div class="bf-card-phased-badge" title="Treated as though it doesn't exist (rule 702.26)${p.phasedOutWith ? '. Phased out with what it is attached to' : ''}">Phased out</div>` : ''}
      ${hasSBA ? `<div class="bf-card-sba-badge" title="State-based action required">${uiIcon('alert')}</div>` : ''}
      ${renderBfCounterBadges(p)}
    </div>`;
  }

  // cardHtml with its attachers (and ghost attachers) fanned out behind it
  function fanBehind(cardHtml, attachers, ghosts) {
    if (!attachers.length && !ghosts.length) return cardHtml;
    const total = attachers.length + ghosts.length;
    const one = (ap, i, draw) => `<div class="bf-attached" style="--i:${i}; --n:${total};">${wrapWithAttachers(ap, draw(ap))}</div>`;
    const fan = [
      ...attachers.map((ap, i) => one(ap, i, renderCardDiv)),
      ...ghosts.map((ap, i) => one(ap, attachers.length + i, renderGhostCardDiv)),
    ].join('');
    return `<div class="bf-attach-group"><div class="bf-attach-target">${cardHtml}</div><div class="bf-attached-fan">${fan}</div></div>`;
  }

  function wrapWithAttachers(targetPerm, cardHtml) {
    return fanBehind(cardHtml, attachersByTarget.get(targetPerm.id) || [], ghostAttachersByTarget.get(targetPerm.id) || []);
  }

  function renderGhostCardDiv(p) {
    const isSelected = p.id === Battlefield.inspectedId;
    const _cardFs = finalStates.get(p.id);
    const ctrl = _cardFs?.controller || p.owner || 'player_0';
    const ownerPlayer = Battlefield.getPlayer(ctrl);
    const ownerLabel = ownerPlayer ? ownerPlayer.name : ctrl;
    return `<div class="bf-card bf-card-ghost ${isSelected ? 'bf-card-selected' : ''}"
      data-id="${p.id}"
      title="Controlled by ${escapeAttr(ownerLabel)} — click to inspect"
      onclick="pressCard(event, '${p.id}')" oncontextmenu="cardContextMenu(event, '${p.id}')">
      ${p.imageUri ? `<img src="${pictureOf(p, _cardFs)}" alt="${escapeAttr(p.name)}" class="bf-card-img" draggable="false" decoding="sync">` : `<div class="bf-card-no-img"><span>${escapeHtml(p.name)}</span></div>`}
      <div class="bf-card-overlay"></div>
      <div class="bf-card-ghost-badge">${escapeHtml(ownerLabel)}</div>
      ${p.label ? `<div class="bf-card-label" aria-hidden="true">${escapeHtml(p.label)}</div>` : ''}
      ${renderBfCounterBadges(p)}
    </div>`;
  }

  if (_zoneView !== 'battlefield') { renderZoneCards(container); return; }
  drawCards(container, renderItems.map(item => {
    if (item.type === 'card') return wrapWithAttachers(item.perm, renderCardDiv(item.perm));
    else {
      // Mutate stack: render as a grouped container with stacked cards (top first)
      const topPerm = item.stackPerms[0];
      const topFs = finalStates.get(topPerm ? topPerm.id : '');
      const mergedName = topPerm ? _stateName(topFs, topPerm) : '';
      const isAnySelected = item.stackPerms.some(sp => sp.id === Battlefield.inspectedId);
      let stackHtml = `<div class="bf-mutate-stack ${isAnySelected ? 'bf-mutate-stack-selected' : ''}">
        <div class="bf-mutate-stack-label">Mutate: ${escapeHtml(mergedName)}</div>
        <div class="bf-mutate-stack-cards">
          ${item.stackPerms.map((sp, idx) => {
            const isNonTop = idx !== 0;
            const stackLabel = idx === 0 ? '<div class="bf-mutate-pos-badge">Top</div>'
              : (idx === item.stackPerms.length - 1 ? '<div class="bf-mutate-pos-badge bf-mutate-pos-bottom">Bottom</div>' : '<div class="bf-mutate-pos-badge bf-mutate-pos-mid">Middle</div>');
            // (A non-top card is greyed and takes no press: styles.css.)
            const cardHtml = renderCardDiv(sp).replace('class="bf-card', `class="bf-card bf-card-in-stack${isNonTop ? ' bf-card-stack-non-top' : ''}`);
            return cardHtml + stackLabel;
          }).join('')}
        </div>
      </div>`;

      // Collect auras/equipment attached to any member of this stack, then fan them
      // behind the whole stack container (they are already excluded from the main grid).
      const stackAttachers = [];
      const stackGhosts = [];
      for (const sp of item.stackPerms) {
        stackAttachers.push(...(attachersByTarget.get(sp.id) || []));
        stackGhosts.push(...(ghostAttachersByTarget.get(sp.id) || []));
      }
      stackAttachers.sort((a, b) => b.timestamp - a.timestamp);
      stackGhosts.sort((a, b) => b.timestamp - a.timestamp);
      return fanBehind(stackHtml, stackAttachers, stackGhosts);
    }
  }).join('') + (isPhoneLayout() ? _addCardTile() : ''), _gridPlace());
  // Live-text patches get the card's own background (ui-live-bg.js)
  applyLiveBackgrounds();
}

// The counters with a token of their own in SVGs/, written by SVGs/_generate_icons.py (which prints this line). Any other is a text badge.
const COUNTER_ICON_SET = new Set(["acorn","aegis","age","aim","arrow","arrowhead","awakening","bait","blaze","blessing","blight","blood","bloodline","bloodstain","book","bore","bounty","brain","bribery","brick","burden","cage","carrion","cell","charge","chorus","coin","collection","component","conqueror","contested","contract","corpse","corruption","crank","credit","croak","crystal","cube","currency","death","deathtouch","decayed","defender","defense","delay","depletion","descent","despair","devotion","discovery","divinity","doom","double-strike","dread","dream","duty","echo","egg","elixir","ember","energy","enlightened","eon","eruption","everything","exalted","experience","exposure","eyeball","eyestalk","fade","fate","feather","feeding","fellowship","fetch","filibuster","film","finality","fire","first-strike","flame","flash","flood","flying","foreshadow","fungus","fury","fuse","gem","ghostform","glyph","gold","growth","hack","harmony","haste","hatching","hatchling","healing","hexproof","hexproof-black","hexproof-blue","hexproof-green","hexproof-red","hexproof-white","hit","hone","hoofprint","hope","hour","hourglass","hunger","husk","ice","immunity","impostor","incarnation","incubation","indestructible","infection","influence","ingenuity","ingredient","intel","intervention","invasion","invitation","isolation","javelin","judgment","keyword","ki","kick","knickknack","knowledge","landmark","level","lifelink","loot","lore","loyalty","luck","lure","magnet","manabond","manifestation","mannequin","mask","matrix","memory","menace","midway","mine","mining","mire","music","muster","necrodermis","nest","net","night","odor","oil","omen","ore","page","pain","palliation","paralyzation","pause","peace","petal","petrification","phylactery","phyresis","pin","plague","plan","plot","point","poison","polyp","possession","pressure","prey","promotion","pupa","quest","rad","rally","reach","recording","refine","rejection","reprieve","rev","revival","ribbon","ritual","rope","rust","scream","scroll","shadow","shell","shield","shred","silver","sin","skewer","skull","sleep","sleight","slime","slumber","soot","soul","spark","spite","spooky","spore","stash","storage","story","strife","study","stun","supply","suspect","takeover","task","theft","ticket","tide","time","tower","training","training-swords","trample","trap","treasure","unity","unlock","valor","velocity","verse","vigilance","vitality","void","volatile","vortex","vow","voyage","wage","ward","winch","wind","wish","wreck"]);

// Bump when the tokens are written again: their names stay the same, so only this makes a browser load them anew.
const ICON_VER = 24;

/* The tokens that have a number in them, as printed: the dark octagon of the punchcards with +1/+1 on it, the loyalty and defense of the card's
   frame, a Saga's chapter, the level arrow. [outline, where the number's middle is, how wide it may be] */
const _TOKEN_SHAPES = {
  pt: ['M50 2 L83.9 16.1 L98 50 L83.9 83.9 L50 98 L16.1 83.9 L2 50 L16.1 16.1 Z'],
  loyalty: ['M3 20 Q22 21 34 7 Q41 17 50 17 Q59 17 66 7 Q78 21 97 20 Q87 42 96 66 Q70 68 50 94 Q30 68 4 66 Q13 42 3 20 Z', 50, 47, 62],
  defense: ['M50 2 Q54 12 63 16 Q73 17 82 12 Q80 22 85 31 Q90 40 98 46 Q89 52 87 62 Q84 72 86 84 Q74 81 65 84 Q56 89 50 98 Q44 89 35 84 Q26 81 14 84 Q16 72 13 62 Q11 52 2 46 Q10 40 15 31 Q20 22 18 12 Q27 17 37 16 Q46 12 50 2 Z', 50, 50, 58],
  lore: ['M50 2 L92 26 V74 L50 98 L8 74 V26 Z', 50, 50, 60],
  level: ['M2 18 H68 L98 50 L68 82 H2 Z', 42, 50, 58],
};
const _roman = (n) => n > 0 && n < 40 ? 'X'.repeat(n / 10) + ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'][n % 10] : String(n);

// The numbers in them, drawn as the symbols are: [width, shape] of each, 100 high. Written by SVGs/_generate_icons.py.
const _TOKEN_GLYPHS = {'0': [60, 'M26 2C21 4 17 6 14 9C10 14 7 19 5 25C4 29 3 34 2 39L2 47C1 61 4 82 15 92C19 96 25 98 31 98C37 98 42 95 46 91C50 86 53 81 55 75C56 71 57 66 58 61C58 56 58 51 58 45L58 39L56 31C55 24 52 17 48 11C46 9 44 6 41 5C39 4 36 3 34 2C31 2 29 2 26 2ZM30 83C28 83 26 82 25 80C23 76 22 71 21 67C20 63 20 59 20 55C20 48 20 17 30 17C39 17 40 41 40 47L40 51C40 56 40 62 39 67C38 71 37 76 35 80C34 82 32 83 30 83Z'], '1': [50, 'M48 98L48 94L48 91C48 91 46 90 46 90C43 88 41 87 39 85C38 84 37 83 37 83L36 69L35 54L35 51C35 43 35 34 36 26L37 11L37 3C37 3 37 3 37 2L36 2L32 3C29 3 27 3 25 2L22 2C21 3 17 8 17 9L12 14C10 17 7 20 4 22C3 23 2 24 2 24L3 26L4 29L5 32C5 32 5 33 5 33C5 33 6 33 6 33L9 31C11 30 13 29 15 28L17 27L18 27C18 28 18 28 18 28L18 32L19 37L20 49L20 52L20 57L20 61L19 75L18 83C18 84 16 84 16 85C14 86 12 88 10 89L8 90C7 90 6 91 6 91L6 94L6 97C6 98 6 98 6 98C8 98 9 98 11 98L17 97C21 96 25 96 28 96L37 97L47 98C48 98 47 98 48 98Z'], '2': [60, 'M54 98C54 98 54 98 54 97L54 89L55 83L56 76L58 70C58 70 58 70 58 70C58 70 57 70 57 70L51 75L44 80L41 80C37 81 34 81 30 80L27 80C27 80 27 80 27 80C27 80 27 80 27 79L34 70C42 60 52 48 55 34C58 22 53 8 40 3C37 2 34 2 30 2C20 2 12 7 8 17C6 20 5 24 5 27C5 28 5 28 5 28C7 29 10 29 12 30L19 33C19 33 19 33 19 33L20 29C21 25 22 21 25 19C26 17 28 17 30 17C31 17 32 17 33 17C36 19 37 23 38 26C39 39 31 52 23 61C20 66 16 71 12 76L3 86L3 91L3 97C3 97 3 98 3 98C4 98 3 98 4 98L11 97L25 96C31 96 37 96 43 97L53 98C54 98 54 98 54 98Z'], '3': [59, 'M41 47C41 47 41 47 41 47L43 45L47 41C52 36 55 29 54 21C54 19 53 16 52 14C49 8 43 4 37 3C35 2 33 2 32 2C26 2 21 3 16 6C12 9 9 13 7 17C7 18 5 23 5 24C5 25 8 26 9 26L12 29L15 32C15 32 15 32 15 32C15 31 15 31 15 31L16 29C17 25 19 22 21 19C23 18 25 17 28 17C30 17 31 17 33 19C37 22 37 30 34 34C33 36 32 38 29 39C27 40 25 41 22 41L20 41C20 41 19 41 19 41C19 41 19 41 19 42L20 48L19 54C19 55 19 55 19 55C20 55 19 55 20 55L24 55C28 56 31 56 34 58C37 61 39 64 39 68C40 77 34 84 25 83C23 83 22 82 21 82C18 80 15 78 13 75L10 72C10 72 10 72 10 72C10 72 10 72 10 72L8 75L6 80C5 81 2 84 2 85C2 86 4 89 5 89C9 94 16 97 22 98C39 100 54 92 57 75C58 66 56 56 48 51L44 49L41 47C41 47 41 47 41 47Z'], '4': [62, 'M48 98C48 95 47 92 47 89C47 87 47 84 48 81C48 80 48 78 49 77C50 76 53 77 54 77L56 77L57 77C58 74 58 72 58 69L61 63L60 62L57 62C56 62 49 63 48 62C48 62 48 56 47 55C46 45 45 36 46 26L47 11L48 3C48 3 48 2 48 2C48 2 48 2 47 2L43 3L38 3C37 3 34 2 33 2C32 3 32 5 31 6L26 19L25 23L20 34L11 49L4 60L2 64C2 65 2 68 2 69L2 76C2 77 2 77 2 77L3 77L12 76C17 76 22 76 27 77C27 77 29 77 30 77L31 84C31 86 31 89 31 91L30 97C30 98 30 98 30 98C31 98 33 98 34 98C36 97 38 97 40 97L47 98C48 98 48 98 48 98ZM17 62C17 62 16 62 16 61L19 57C21 53 23 49 25 45L27 39C28 37 29 36 30 34C30 34 30 34 30 34L30 37L30 41L29 51L30 61L30 62C30 62 30 62 29 62L24 61L21 61L17 62Z'], '5': [59, 'M23 36C23 35 23 36 23 35L23 33C23 30 23 28 23 25C23 24 24 19 24 18C25 18 26 18 27 18L31 17C35 17 38 17 42 17C44 17 46 18 49 18L49 17L50 14L51 9L54 3C54 3 54 2 54 2C54 2 53 2 53 2L48 3L38 4C34 4 29 4 25 4L18 3L10 2C9 2 9 2 9 2C9 2 9 3 9 3L10 11L10 20L10 23L10 27C10 33 10 39 9 44L8 53C8 53 8 53 8 54C8 54 9 54 9 54L13 52C18 50 23 48 29 49C31 50 34 51 35 53C40 59 40 73 35 79C33 81 31 82 28 83C25 83 22 83 20 82C17 81 15 80 13 78L9 74C9 74 9 74 9 74C8 75 8 76 7 77L5 83C4 84 2 86 2 87C2 88 6 91 7 92C11 96 18 98 23 98C42 99 54 89 57 70C58 63 57 56 54 49C51 43 46 38 39 36C38 36 36 35 34 35L28 35L23 36Z'], '6': [60, 'M23 41C23 39 24 37 25 35L26 31C30 26 36 22 43 19C45 18 47 18 49 17C50 17 52 16 53 16C53 16 53 16 53 15L51 10L50 7L50 4C50 4 50 3 50 3C50 3 50 3 49 3L46 4C40 4 34 6 29 9C27 10 25 11 23 13C17 17 12 23 9 29C6 35 4 40 3 46C2 49 2 52 2 56C1 70 5 91 21 96C26 98 32 98 37 97C42 96 47 93 50 89C54 85 56 79 57 73L58 69C59 58 56 45 47 39C43 37 39 36 35 36C32 36 29 37 26 39L23 41C23 41 23 41 23 41ZM32 50C34 50 35 51 36 52C37 53 38 55 39 56C41 63 42 85 31 84C29 84 26 83 25 81C21 77 21 69 21 63C21 61 21 59 22 56C22 55 23 53 24 52C26 50 29 50 32 50Z'], '7': [59, 'M34 98C34 98 34 98 34 97L35 91C35 84 36 78 37 72C40 56 46 40 53 25L58 14L58 9L58 5L58 3C58 3 58 2 58 2C58 2 58 2 57 2L55 2L45 3C39 4 33 4 27 4C22 4 17 3 12 3L5 2L4 2C4 3 4 3 4 3L4 11C4 14 4 18 4 21C3 22 2 29 2 30L7 33C7 33 7 33 7 33C7 33 7 33 7 33L11 28C13 25 15 23 17 21L19 19L23 19C25 18 27 18 29 18L33 18L35 19L39 19C39 19 39 19 40 19C40 19 40 20 40 20L36 26C34 30 31 35 29 39C23 53 19 68 16 83L14 94L14 97C14 98 14 98 14 98C16 98 19 97 21 97L25 97C27 97 29 97 31 98L33 98C34 98 34 98 34 98Z'], '8': [60, 'M42 47C42 47 42 47 42 47L46 44C49 41 52 37 53 33C54 29 54 25 54 21C52 9 43 2 31 2C29 2 26 2 24 3C15 4 8 12 6 21C6 26 6 31 8 35C9 39 11 42 14 45L17 48C17 48 17 48 17 48C16 49 15 50 14 50C12 52 9 54 7 56C4 60 2 65 2 70L2 74C2 80 5 87 10 91C14 95 19 97 25 98C37 99 51 95 56 82C57 80 57 78 58 76L58 71C58 62 54 56 47 51L42 47ZM26 54C28 55 29 56 30 57C37 61 41 67 40 74C40 77 39 80 37 82C35 83 32 84 30 84C20 84 18 75 19 67C19 63 21 59 24 56C24 55 25 55 26 54ZM33 41C32 40 30 39 29 39C24 35 22 31 22 25C22 22 23 19 25 17C26 16 28 15 30 15C36 15 38 21 38 27C38 31 37 35 35 39C34 39 34 40 33 41Z'], '9': [60, 'M37 59C37 59 38 59 38 59C38 61 36 64 35 65L34 69C30 74 24 78 17 81L12 83L8 84L7 84C8 86 8 88 9 90L9 93C10 94 10 95 10 97C10 97 10 97 11 97L14 96C20 95 26 94 31 91C33 90 35 89 37 87C48 79 55 67 57 54C58 51 58 49 58 46L58 42L58 38C58 32 57 26 55 21C54 19 53 16 52 14C48 8 42 4 35 2C30 2 26 2 22 3C15 5 9 10 6 16C5 18 4 20 4 22C2 27 2 32 2 37C2 40 2 42 3 45C4 51 8 58 13 61L17 63C21 64 25 64 29 63C31 63 33 62 35 61L37 59C37 59 37 59 37 59ZM28 16C31 16 33 17 35 19C38 22 39 29 39 33C39 38 40 43 37 47C35 49 33 50 30 50C21 51 20 40 20 33C20 29 20 22 23 19C25 17 26 16 28 16Z'], '+': [52, 'M36 78C36 78 36 78 36 77L34 71L33 64L33 61L33 58C33 57 33 58 33 57C34 57 35 57 36 57C39 57 42 57 45 58L51 60C52 60 52 60 52 60C52 58 52 56 51 55L51 49L52 41C52 41 52 40 52 40C52 40 52 40 51 40L45 42C42 43 39 43 36 43L34 43L33 43C33 43 33 43 33 42L33 39L33 36L34 29L36 23C36 23 36 22 36 22C36 22 35 22 35 22L27 23L23 23L17 22C17 22 17 22 16 22C16 23 16 23 16 23L18 29L19 36L19 39L19 42C19 42 19 43 19 43C19 43 18 43 18 43L16 43C13 43 10 43 7 42L1 40C1 40 0 40 0 40C0 41 0 40 0 41L1 48C1 51 1 53 0 56L0 59C0 60 0 60 0 60C0 60 1 60 1 60L7 58C10 57 13 57 16 57L18 57C19 57 19 57 19 57L19 58L19 61L19 64L18 71L16 77L16 78C17 78 16 78 17 78L24 77L29 77C31 77 33 78 36 78Z'], '−': [46, 'M46 60C46 58 46 57 46 56C45 54 45 51 45 49L46 41C46 41 46 40 46 40L45 40L37 42C33 43 30 43 26 43L22 43C18 43 13 43 9 42L1 40C1 40 0 40 0 40C0 41 0 41 0 41L1 49L1 55C0 56 0 58 0 60L1 60L9 58C13 57 17 57 21 57C26 57 31 57 37 58L45 60C46 60 46 60 46 60Z'], 'I': [36, 'M34 98L34 94C34 93 34 91 34 90L32 89C31 88 28 85 27 84L26 73L26 64L25 54L25 47L26 36L26 26L27 16C28 15 31 12 32 11C33 11 34 11 34 10L34 6L34 3C34 3 34 2 34 2L33 2C31 2 29 3 27 3L22 3C18 4 14 3 9 3C7 3 5 2 3 2L2 2C2 3 2 3 2 3L2 6L2 8L2 10C2 11 3 11 4 11C5 12 9 15 9 16L10 27C10 37 11 47 11 57L9 84C9 85 5 88 4 89C3 89 2 90 2 90L2 94L2 97C2 98 2 98 2 98C2 98 3 98 3 98L8 97L14 97C18 97 23 97 27 97L33 98C34 98 34 98 34 98Z'], 'V': [70, 'M42 98C42 98 42 98 42 97L44 88C46 80 47 72 49 65C52 49 57 33 62 17C62 16 63 15 63 14C65 12 67 11 68 10L70 9C70 8 70 7 70 6L70 3C70 3 70 2 70 2C70 2 70 2 69 2L63 3C60 3 58 3 55 3L45 2L44 2C44 3 44 2 44 3L44 6L44 9C44 9 45 10 45 10C47 11 48 12 50 13C50 13 51 14 51 14L50 21C49 26 48 32 47 37C46 43 44 48 42 54L40 59L39 62C39 62 39 62 39 62C39 62 39 62 39 62L36 55C33 48 30 40 29 33L27 21L25 14C25 13 28 11 29 10L31 9C31 8 31 6 31 6L31 3C31 3 31 2 31 2C31 2 31 2 30 2C28 2 26 3 24 3C19 3 14 4 10 3L5 2L1 2L0 2C0 3 0 2 0 3L0 6L0 9C0 9 3 11 4 11C5 12 6 13 7 14L16 42L18 47C21 58 24 70 26 81L28 90L30 97L30 98C33 98 35 97 37 98C39 98 40 98 42 98Z'], 'X': [70, 'M70 98L70 94L70 91C70 91 69 90 69 90C67 89 65 88 63 86L58 79C56 74 53 69 51 65L46 53L44 47L46 42L50 32C52 27 55 23 58 19L61 14C62 13 63 12 64 11L68 9L68 7L68 5L68 3C68 3 68 2 68 2C68 2 68 2 67 2L61 3C58 3 56 3 53 3L43 2L42 2C42 3 42 2 42 3L42 6L42 9C42 9 42 9 42 9L44 10L47 12L48 13C48 14 47 15 47 15L44 22C43 25 42 27 40 29L37 33C37 33 37 33 37 33C36 33 36 32 35 31C32 26 30 21 28 15C28 15 27 14 27 13C27 12 30 11 30 10L32 9C32 8 32 7 32 6L32 3C32 3 32 2 32 2C32 2 32 2 31 2C29 2 27 3 25 3C21 3 16 3 12 3L7 3C5 3 3 2 1 2L0 2C0 3 0 2 0 3L0 5L0 8L0 9L3 11L7 14L10 19C13 23 15 26 17 30C19 33 20 36 22 39L23 44L26 50L23 56L22 61C20 64 19 67 17 71C15 74 13 77 10 81L7 86L3 89C3 90 0 90 0 91L0 94L0 97C0 98 0 98 0 98C3 98 5 97 7 97C10 97 13 97 15 97L21 97L27 98C28 98 27 98 28 98L28 94L28 91C28 90 23 88 22 87C22 86 23 85 23 84C24 81 25 78 26 76C27 73 29 71 30 69L33 65C33 65 33 65 33 65C33 65 33 65 33 65L35 68C37 70 38 73 39 76L42 84C42 84 43 86 43 87L42 88L40 90L38 91C38 92 38 94 38 95L38 97C38 98 38 98 38 98C41 98 43 97 45 97C49 97 54 97 58 97L69 98C70 98 69 98 70 98Z']};

/* A number round the middle (x, y), at most `wide` and `high`; `edge`: with a dark edge, over what lies behind it. */
function _tokenNumber(text, x, y, wide, high, edge) {
  const signs = [...text].map(c => _TOKEN_GLYPHS[c]).filter(Boolean);
  const gap = 9, width = signs.reduce((sum, [w]) => sum + w + gap, -gap);
  const size = Math.min(high / 100, wide / width);
  let left = 0;
  return `<g transform="translate(${(x - width * size / 2).toFixed(1)} ${(y - 50 * size).toFixed(1)}) scale(${size.toFixed(3)})" fill="#fff"`
    + `${edge ? ` stroke="#111115" stroke-width="${(5.5 / size).toFixed(1)}" stroke-linejoin="round" paint-order="stroke"` : ''}>`
    + signs.map(([w, d]) => { const at = left; left += w + gap; return `<path transform="translate(${at})" d="${d}"/>`; }).join('') + '</g>';
}

const _tokenOf = (kind, inside) => `<svg class="bf-counter-tok-img" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">`
  + `<path d="${_TOKEN_SHAPES[kind][0]}" fill="#111115" stroke="#fff" stroke-width="4" stroke-linejoin="round"/>${inside}</svg>`;

function _numberedToken(kind, text) {
  const [, x, y, wide] = _TOKEN_SHAPES[kind];
  return _tokenOf(kind, _tokenNumber(text, x, y, wide, kind === 'level' || kind === 'loyalty' ? 46 : 50));
}

/* +1/+1 as it is written on a card: the first number up and to the left of the slash, the second down and to the right. */
function _ptToken(sign, power, toughness) {
  const high = Math.min(31, 72 / (Math.max(power.length, toughness.length) + 1));
  return _tokenOf('pt', `<path d="M25 75 Q52 53 75 25 Q48 47 25 75 Z" fill="#fff" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/>`
    + _tokenNumber(sign + power, 37, 33, 50, high, true) + _tokenNumber(sign + toughness, 63, 67, 50, high, true));
}

function renderBfCounterBadges(perm) {
  const entries = Object.entries(perm.counters || {}).filter(([,v]) => v > 0);
  if (!entries.length) return '';

  const PT_RE = /^([+-])(\d+)\/([+-])(\d+)$/;

  const makeBadge = ([t, c]) => {
    const title = `${c}× ${t} counter${c !== 1 ? 's' : ''}`;
    const count = c > 1 ? `<span class="bf-counter-count">${c}</span>` : '';

    const m = t.match(PT_RE);
    if (m) {
      const sign = m[1] === '-' ? '−' : '+';
      return `<span class="bf-counter-tok bf-counter-pt" title="${escapeAttr(title)}">${_ptToken(sign, m[2], m[4])}${count}</span>`;
    }

    const norm = t.toLowerCase().trim().replace(/\s+/g, '-');
    if (_TOKEN_SHAPES[norm] && norm !== 'pt') return `<span class="bf-counter-tok" title="${escapeAttr(title)}">${_numberedToken(norm, norm === 'lore' ? _roman(c) : String(c))}</span>`;
    if (COUNTER_ICON_SET.has(norm)) {
      return `<span class="bf-counter-tok" title="${escapeAttr(title)}"><img class="bf-counter-tok-img" src="SVGs/${norm}.svg?v=${ICON_VER}" alt="${escapeAttr(t)}">${count}</span>`;
    }

    const label = c > 1 ? `${c}× ${t}` : t;
    return `<span class="bf-counter-badge bf-counter-default" title="${escapeAttr(title)}">${escapeHtml(label)}</span>`;
  };

  const side = (cls, list) => list.length ? `<div class="bf-card-counters-${cls}${perm.counters.loyalty ? ' bf-card-counters-high' : ''}">${list.map(makeBadge).join('')}</div>` : '';
  return side('left', entries.filter(([t]) => !PT_RE.test(t))) + side('right', entries.filter(([t]) => PT_RE.test(t)));
}

// A card printed on its side lies on its side: a split card or Room, a plane,
// and a battle while its battle face is up (Scryfall files battles as
// "transform", so the layout does not say).
function _cardIsSideways(p) {
  return !!p.isSideways || (!p.isFaceDown && (p.printedTypes || []).includes('Battle'));
}

/* [KEY: LIVE-PATCHES]
   "Live text" on a battlefield card: where the final state differs from what
   the image prints, a patch is drawn over that part of the image (type line,
   power/toughness). A card nothing has changed keeps its image untouched.
   Display only: the values come from the final state. */

// Where the type line is printed. 'line' is the usual place (every normal
// frame, old and new); anything else gets a bar near the foot of the card.
/* The smallest print on a real card, in hundredths of its width: the wordiest cards of the card file,
   planeswalkers, Sagas, Classes and Adventures among them, measured on Scryfall's scans. Teferi, Who Slows the Sunset and Lukka, Coppercoat Outcast have the smallest: small
   letters 1.34% of the width high, lines 2.86% apart (5.1 points), which is this size of the fonts used here. Text that does not fit at it is
   scrolled on the card (_liveScroll, ui-live-bg.js). A card on its side is wider by 680 / 488. */
const LIVE_FONT_LEAST = 2.9;
let _liveForce = null;      // { p, kind, spot }: one card built as another kind (see renderLivePatches)
// The layout of the side shown: a card printed on both sides of itself has one for each.
function _liveLayout(p) {
  const c = p.scryfallData || {};
  return (c.layout === 'reversible_card' ? ((c.card_faces || [])[p.activeFaceIndex || 0] || {}).layout : c.layout) || 'normal';
}
// A token that is a copy of a card is shown as that card, in its frame.
function _liveTokenFrame(p) {
  const c = p.scryfallData || {};
  return !!p.isToken && (!c.layout || /token|emblem/.test(c.layout) || /\bToken\b/.test(c.type_line || ''));
}
function _liveTypeSpot(p) {
  if (_liveForce && _liveForce.p === p) return _liveForce.spot;
  const c = p.scryfallData || {}, lay = _liveLayout(p), isToken = _liveTokenFrame(p);
  if (p.isFaceDown || isToken || c.full_art || c.textless || c.border_color === 'borderless') return 'foot';
  if ((c.frame_effects || []).includes('showcase') && c.frame !== '1997') return 'foot';
  if (!['normal', 'transform', 'modal_dfc', 'meld', 'adventure', 'prepare', 'mutate', 'prototype', 'leveler'].includes(lay)) return 'foot';
  if ((p.printedSubtypes || []).some(t => t === 'Saga' || t === 'Class' || t === 'Case' || t === 'Room')) return 'foot';
  if ((p.printedTypes || []).includes('Battle')) return 'foot';
  return 'line';
}

// Which frame the card's image has, for the live patches: 'line' (the usual one); a frame whose type bar
// ui-live-bg.js finds in the image ('showpw', a planeswalker: tried as 'pw', else glass; 'token', 'token03' (the 2004-2014 token frame), 'saga', 'class');
// a frame read from measured places ('room', 'battle', 'token97'); or 'foot' (anything else: glass alone, _glassHtml).
function _liveKind(p) {
  if (_liveForce && _liveForce.p === p) return _liveForce.kind;
  const c = p.scryfallData || {}, lay = _liveLayout(p), isToken = _liveTokenFrame(p);
  if (p.isFaceDown) return 'foot';
  // (Magic Online's own printings are drawn a little smaller, every box a few pixels off its place but on the old frame.)
  if (c.set === 'prm' && !['1993', '1997'].includes(c.frame)) return 'foot';
  const plain = !c.full_art && !c.textless && c.border_color !== 'borderless' && !(c.frame_effects || []).includes('showcase');
  // (A special printing may have the usual boxes, but a dark type bar or text box with white print: extended art, "inverted".)
  const dark = (c.frame_effects || []).some(e => e === 'extendedart' || e === 'inverted');
  // (Not read: the station symbols, which stand half outside the text box; and on these printings the bands of a leveler and the box of a planeswalker.)
  if (p._spacecraftData || /^Station\b/m.test(p.oracleText || '') || ((!plain || dark) && lay === 'leveler') || ((dark || c.full_art) && (p.printedTypes || []).includes('Planeswalker'))) return 'foot';
  // (A borderless planeswalker prints the usual loyalty shields and boxes, over the art: tried as one.)
  if (!plain && !['future', '1997'].includes(c.frame) && !c.textless && !isToken && (p.printedTypes || []).includes('Planeswalker')
      && ['normal', 'transform', 'modal_dfc', 'meld'].includes(lay)) return 'showpw';
  // (On the 1997 frame it prints its abilities as any card does.)
  if (_liveTypeSpot(p) === 'line') return (p.printedTypes || []).includes('Planeswalker') && c.frame !== '1997' ? 'showpw' : dark ? 'show' : 'line';
  // The token frame of 2004 to 2014 (Scryfall calls some of them full-art)
  if (isToken && c.frame === '2003' && lay === 'token' && !c.textless && c.border_color !== 'borderless') return 'token03';
  // The promo tokens of 2001 to 2003: the lower part of the 1997 card frame
  if (isToken && c.frame === '1997' && lay === 'token' && ['mpr', 'pr2', 'p03'].includes(c.set)) return 'token97';
  // A showcase, borderless or full-art printing may still have its boxes in the usual places: tried as the
  // usual frame once its image is read ('show'), the glass kept as fallback. (An Adventure, Omen or
  // prepare card is tried with only its own page of the book: the showcase frames of eld, woe, tdm and hob
  // keep the book in the usual place.)
  if (!plain && c.frame !== 'future' && !c.textless && !isToken
      && ['normal', 'transform', 'modal_dfc', 'meld', 'mutate', 'prototype', 'leveler', 'adventure', 'prepare'].includes(lay)
      && !(p.printedSubtypes || []).some(t => t === 'Saga' || t === 'Class' || t === 'Case' || t === 'Room')
      && !(p.printedTypes || []).some(t => t === 'Battle' || t === 'Planeswalker')) return 'show';
  // (The same for a Saga: tried as the Saga frame.)
  if (!plain && c.frame === '2015' && !c.textless && !isToken && (lay === 'saga' || (lay === 'transform' && (p.printedSubtypes || []).includes('Saga')))) return 'showsaga';
  // (And for a token: Scryfall calls most vanilla tokens of 2019 to 2021 full-art, and a few textless.)
  if (!plain && c.frame === '2015' && isToken && (lay === 'token' || !c.layout)) return 'showtoken';
  // (A double-faced token's side is a token frame too, or the dark back of a card that transforms.)
  if (c.frame === '2015' && isToken && lay === 'double_faced_token') return 'showtoken';
  // A textless printing has no text box, but most creatures print their P/T on the usual plate and some a
  // type line on a dark bar near the foot: tried with those rewritten in place ('showbare').
  if (c.textless && c.frame === '2015' && !isToken && !(p.printedSupertypes || []).includes('Basic')
      && ['normal', 'transform', 'modal_dfc', 'meld'].includes(lay)
      && !(p.printedTypes || []).some(t => t === 'Battle' || t === 'Planeswalker')) return 'showbare';
  // A flip card (Kamigawa): each half has its own small text box, type bar and P/T; a flipped one is shown
  // turned around ('...b'). (Two were reprinted on the 2015 frame, with the halves in other places.)
  if (lay === 'flip' && plain && !isToken && p.isTransformable && (c.frame === '2003' || c.frame === '2015')) return (c.frame === '2003' ? 'flip03' : 'flip15') + (_liveFlipped(p) ? 'b' : '');
  if (!plain || c.frame !== '2015') return 'foot';
  if (p.isRoom && p.roomFaces && lay === 'split') return 'room';
  if ((p.printedTypes || []).includes('Battle')) return 'battle';
  if (isToken && (lay === 'token' || !c.layout)) return 'token';
  // (A Saga that transforms is filed as "transform": its front has the Saga frame.)
  if (lay === 'saga' || (lay === 'transform' && (p.printedSubtypes || []).includes('Saga'))) return 'saga';
  if (lay === 'class' || lay === 'case') return 'class';     // a Case has the Class frame: art left, text right
  return 'foot';
}

// A flip card that has been flipped is shown turned around, so the half it now is reads upright.
function _liveFlipped(p) {
  return (p.scryfallData || {}).layout === 'flip' && !!p.isTransformable && (p.activeFaceIndex || 0) === 1 && !p.isFaceDown;
}

// A card whose text box is an open book: its own rules on one page, the spell it carries on the other.
// 'r': an Adventure or Omen (own rules on the right page); 'l': a prepare card (left); '' for any other card.
function _livePage(p) {
  const lay = _liveLayout(p);
  return lay === 'adventure' ? 'r' : lay === 'prepare' ? 'l' : lay === 'mutate' ? 'm' : '';   // ('m': one page, in two shades)
}

// Printings with their words in a place of their own (the pages of _liveBgAnalyzeOwn).
function _liveOwnPlace(p) {
  const c = p.scryfallData || {}, lay = _liveLayout(p);
  return c.set === 'eos' || (c.set === 'eoe' && c.border_color === 'borderless' && (p.printedSubtypes || []).includes('Planet')) ? 'low'
    : (c.frame_effects || []).includes('extendedart') && !c.full_art ? 'ext' : { slz: 'zine', trk: 'trek', acr: 'shards' }[c.set]
    || (c.full_art || (c.promo_types || []).includes('japanshowcase') ? 'art' : lay === 'modal_dfc' ? 'two' : '');
}

// The 1993 and 1997 frames print the type line and P/T in white straight on the frame, and their text box is narrower.
function _liveOldFrame(p) {
  const f = (p.scryfallData || {}).frame;
  return f === '1993' || f === '1997';
}

// The type line's words, the new ones marked; changed: it is not the printed one.
function _liveTypeWords(p, fs) {
  const same = (a, b) => a.length === b.length && a.every(t => b.includes(t));
  const sup = fs.supertypes || [], typ = fs.types || [], sub = fs.subtypes || [];
  const pSup = p.printedSupertypes || [], pTyp = p.printedTypes || [], pSub = p.printedSubtypes || [];
  const tok = (t, printed) => printed.includes(t) ? escapeHtml(t) : `<span class="bf-live-new">${escapeHtml(t)}</span>`;
  const left = [...sup.map(t => tok(t, pSup)), ...typ.map(t => tok(t, pTyp))];
  if (_liveKind(p) === 'token' || (p.isToken && _liveKind(p) === 'foot' && !p.isFaceDown)) left.unshift('Token');          // as the token's own type line prints it
  // "Every creature type" / "every land type" as one phrase, like the inspector's chip
  let subs = sub, all = [];
  const cat = TypeCatalog;
  if (fs.isAllCreatureTypes) {
    const every = cat.everyCreatureType();
    subs = subs.filter(t => !every.has(t));
    all.push('<span class="bf-live-new">All creature types</span>');
  }
  if (fs.isAllLandTypes && cat.landTypes?.size) {
    subs = subs.filter(t => !cat.officialSubtypes.land.has(t));
    all.push('<span class="bf-live-new">All land types</span>');
  }
  const right = [...all, ...subs.map(t => tok(t, pSub))];
  return { changed: !(same(sup, pSup) && same(typ, pTyp) && same(sub, pSub)), text: (left.join(' ') + (right.length ? ' — ' + right.join(' ') : '')) || 'No types' };
}

function _liveTypeLineHtml(p, fs) {
  const { changed, text } = _liveTypeWords(p, fs), spot = _liveTypeSpot(p);
  if (!changed) return '';
  // A Room's type bar is dark with white words, across both doors
  if (_liveKind(p) === 'room') return `<div class="bf-live-type bf-live-type-room bf-live-light bf-live-wait">${text}</div>`;
  if (_liveKind(p) === 'battle') return `<div class="bf-live-type bf-live-type-battle bf-live-wait">${text}</div>`;
  // A promo token of 2001 to 2003 prints it in white on its coloured panel
  if (_liveKind(p) === 'token97') return `<div class="bf-live-type bf-live-type-t97 bf-live-light bf-live-wait">${text}</div>`;
  if (_liveKind(p).startsWith('flip')) return `<div class="bf-live-type bf-live-type-flip bf-live-type-${_liveKind(p)} bf-live-wait">${text}</div>`;
  const look = spot === 'foot' ? ' bf-live-drawn' : _liveOldFrame(p) ? ' bf-live-light' : '';
  return `<div class="bf-live-type bf-live-type-${spot}${look}">${text}</div>`;
}

// The name, when it is not the printed one (a copy, a name set by an effect): over the title bar on the
// usual frame, where ui-live-bg.js reads it, else on a drawn bar at the top.
function _liveNameChanged(p, fs) {
  // (A Room has the names of its open doors, printed on them; a copy of a locked one has no name.)
  if (p.isRoom && !fs.copySource && p.name.split(' // ').includes(fs.name)) return false;
  return !p.isFaceDown && (!!fs.name || !!fs.copySource) && fs.name !== p.name;
}
function _liveNameHtml(p, fs) {
  if (!_liveNameChanged(p, fs)) return '';
  const read = _liveKind(p) === 'line' && _liveTypeSpot(p) === 'line';
  const look = read ? (_liveOldFrame(p) ? ' bf-live-light' : '') : ' bf-live-drawn';
  return `<div class="bf-live-name${look}"><span class="bf-live-new">${escapeHtml(fs.name || 'No name')}</span></div>`;
}
// How many mana symbols the title bar prints (where the name ends)
function _liveCostSymbols(p) {
  const sc = p.scryfallData || {};
  const face = (sc.card_faces || [])[p.activeFaceIndex || 0] || sc;
  return ((face.mana_cost != null ? face.mana_cost : sc.mana_cost) || '').match(/\{[^}]+\}/g)?.length || 0;
}

// The colour of a card's power/toughness box, from the colours of its frame
function _livePlateColor(p) {
  const tone = { W: '#f3efe2', U: '#bcd3e6', B: '#b4aca6', R: '#e6b092', G: '#bfd3b6', White: '#f3efe2', Blue: '#bcd3e6', Black: '#b4aca6', Red: '#e6b092', Green: '#bfd3b6' };
  const cols = (p.printedColors || []).filter(c => tone[c]);
  if (cols.length > 1) return '#e0cd8c';  // gold
  if (cols.length === 1) return tone[cols[0]];
  if ((p.printedTypes || []).includes('Land')) return '#d2c8b6';
  return '#ccd4d9';  // artifact and colourless
}

// (A printed "*" is kept as 0, so a characteristic-defining value always shows.)
function _livePtChanged(p, fs) {
  const band = _levelBandOf(p, fs) || { power: p.printedPower, toughness: p.printedToughness };
  return p.isFaceDown || fs.power !== band.power || fs.toughness !== band.toughness;
}

// (rewritten: its text box is, and with it a leveler's boxes are empty.)
function _livePtHtml(p, fs, rewritten) {
  if (!(fs.types || []).includes('Creature')) return '';
  const pw = fs.power, tg = fs.toughness, band = _levelBandOf(p, fs);
  if (pw == null || tg == null || (!_livePtChanged(p, fs) && !(band && rewritten))) return '';
  // Over a printed box the patch blends into it; where the image prints none a box is drawn.
  const kind = _liveKind(p);
  // (bare: a textless printing tried with its printed plate, see renderLivePatches)
  const bare = !!(_liveForce && _liveForce.p === p && _liveForce.bare);
  const drawn = p.isFaceDown || p.printedPower == null || (_liveTypeSpot(p) === 'foot' && !bare && kind !== 'token' && kind !== 'token03' && kind !== 'token97' && !kind.startsWith('flip'));
  // A planeswalker's loyalty is where a P/T box would be: the box goes beside it
  const look = drawn ? ' bf-live-drawn' + (kind === 'pw' ? ' bf-live-pt-pw' + ((p.scryfallData || {}).frame === '2003' ? ' bf-live-pt-pw03' : '') : kind === 'battle' ? ' bf-live-pt-battle' : kind.startsWith('flip') ? ' bf-live-pt-' + kind : '') : _liveOldFrame(p) ? ' bf-live-light' : '';
  // A drawn box is made to look like a printed one, in the frame's own colour
  const plate = (drawn || bare) ? ` style="--plate:${_livePlateColor(p)}"` : '';
  return `<div class="bf-live-pt${look}"${plate}>${escapeHtml(String(pw))}/${escapeHtml(String(tg))}</div>`;
}

// What one door of a Room prints, read as the card's own abilities are
function _roomHalfAbilities(p, faces, i) {
  const f = faces[i];
  if (!f) return [];
  const cardName = (p.scryfallData && p.scryfallData.name) || p.name;
  let t = _replaceProperNounSelfRef(p.name, _stripReminderText(f.oracle_text || ''), p.isToken, _hasShortName(p, p.scryfallData));
  if (cardName !== p.name) t = _replaceProperNounSelfRef(cardName, t, p.isToken, _hasShortName(p, p.scryfallData));
  return extractAbilities(t);
}

// What a card's own printed thresholds give it (CR 721 station, 711 level up): gives maps each ability (lower
// case) of a station line the card has reached ("4+ | Flying" at 4 or more charge counters) or of its present
// level band to the printed line that gives it; band holds the printed lines of a leveler's bands ("LEVEL
// 2-6", "3/3", "First strike"), which the final state has only while the card is at that level.
function _liveOwnLines(p, printed) {
  const gives = new Map(), band = new Set();
  const count = (t) => (p.counters && p.counters[t]) || 0;
  for (const a of printed) {
    const m = /^(\d+)\+\s*\|\s*(.+)$/.exec(a);
    if (!m || count('charge') < +m[1]) continue;
    const words = m[2].length <= 40 && !/[.:"—]/.test(m[2]) ? m[2].split(/\s*,\s*/) : [m[2]];
    for (const w of words) gives.set(w.toLowerCase(), a);
  }
  const lev = p._levelerData;
  if (lev) {
    const first = printed.findIndex(a => /^LEVEL\b/.test(a));
    if (first >= 0) printed.slice(first).forEach(a => band.add(a));
    const lvl = count('level');
    const at = (lev.brackets || []).find(b => b.min > 0 && lvl >= b.min && (b.max == null || lvl <= b.max));
    // ("Flying, trample" on one line of a band is two abilities.)
    for (const i of (at && at.abilityIndices) || []) for (const a of _abilitiesOnLine(printed[i] || '')) gives.set(a.toLowerCase(), printed[i]);
  }
  // (Which of its sides a card has is a choice, not a change to its text: Frostcliff Siege.)
  if (p._sideData) printed.forEach((a, i) => { if (p._sideData.lines.has(i)) band.add(a); });
  return { gives, band };
}

/* A leveler's three bands each print a P/T box: which of them the card is in now (0: the top one, before its first LEVEL symbol) and what
   that box prints. The symbols are abilities (CR 711.2), so without them, or as a copy of something else, it is the top one. */
function _levelBandOf(p, fs) {
  if (p.isFaceDown || (p.scryfallData || {}).layout !== 'leveler') return null;
  const lev = p._levelerData, lvl = (p.counters && p.counters.level) || 0;
  const at = !lev || fs.copySource || fs.allAbilitiesRemoved || fs.abilitiesRemovedBy305_7 ? 0
    : Math.max(0, lev.brackets.findIndex(b => b.min > 0 && lvl >= b.min && (b.max == null || lvl <= b.max)));
  return { at, power: at ? lev.brackets[at].power : p.printedPower, toughness: at ? lev.brackets[at].toughness : p.printedToughness };
}

// A Spacecraft prints its P/T box beside the station line it becomes a creature at, and a leveler one on each
// level band: both stand in the text box's right side, so rewritten text keeps clear of them.
function _liveSidePlates(p) {
  if (p.printedPower == null) return '';
  return p._levelerData ? ' bf-live-sidept-lev' : p._spacecraftData ? ' bf-live-sidept' : '';
}

// The rules text box, when the abilities are not the printed ones: rewritten on a frame whose text box is in
// the usual place (an ability the print lacks is marked), else a strip of the gained abilities on the art.
// (always: of a card whose boxes are not read, all its words, changed or not: _glassHtml.)
function _liveTextBoxHtml(p, fs, always) {
  const kind = _liveKind(p);
  const token = kind === 'token' || kind === 'token03';
  // (A promo token of 2001 to 2003 always prints a text box; a textless token prints none.)
  const column = kind === 'saga' || kind === 'class' || kind === 'token97' || kind.startsWith('flip') || (token && (p.printedAbilities || []).length > 0 && !(p.scryfallData || {}).textless);
  // An ability it has twice is written once ("Flying" from the print and again from Levitation); a keyword
  // line of the print ("Defender, flying") counts word by word. A face-down card shows none of its print.
  // (A station line "4+ | Flying" or a leveler's band is no keyword line.)
  const printed = p.isFaceDown ? [] : (p.printedAbilities || []);
  const own = _liveOwnLines(p, printed);
  const had = new Set();
  for (const a of printed) {
    // (only a line the card still has: a leveler's band ability is printed but comes and goes)
    if (_isKeywordLine(a) && (fs.abilities || []).includes(a)) _abilitiesOnLine(a).forEach(w => had.add(w.toLowerCase()));
  }
  const abilities = _abilityLinesOnCard(p, fs).filter(a => {
    if (printed.includes(a)) return true;
    const k = String(a).toLowerCase();
    if (had.has(k)) return false;
    // (What a station line the card shows gives it is written in that line: "4+ | Flying" and no "Flying".)
    if (own.gives.has(k) && (fs.abilities || []).includes(own.gives.get(k))) return false;
    for (const w of _isKeywordLine(a) ? _abilitiesOnLine(a) : [a]) had.add(w.toLowerCase());
    return true;
  });
  // (A printed line that names the card is rewritten when the name changes.)
  const name = fs.name || p.name;
  const namesItself = _liveNameChanged(p, fs) && printed.some(a => _replaceThisCard(a, name) !== a);
  // Unchanged: nothing but the print (and what its own station line or level band gives), and every printed
  // line there but a level band's, which the card has only at its level.
  // (A leveler's band gives nothing at another level: Flying from elsewhere is a gain, though a later band prints it.)
  const bands = (p.scryfallData || {}).layout === 'leveler';
  const asPrinted = (a) => own.gives.has(String(a).toLowerCase()) || (printed.includes(a) && !(bands && own.band.has(a)));
  if (!always && kind !== 'room' && !namesItself && abilities.every(asPrinted) && printed.every(a => own.band.has(a) || abilities.includes(a))) return '';
  // Paragraphs in the order a card prints them, what it has gained among its own (cards-textbox.js). A keyword is new unless the print has it.
  const words = new Set(printed.filter(a => _isKeywordLine(a) && !(bands && own.band.has(a))).flatMap(_abilitiesOnLine).map(w => w.toLowerCase()));
  const parasOf = (list, ownLines = fs.allPrintedAbilities) => textBoxParagraphs(list, ownLines, ownLines === fs.allPrintedAbilities ? fs : null).map(para => para.map((x, i) => {
    const text = _replaceThisCard(x.text, name).replace(/\s+([.,;])/g, '$1');
    return { text: i ? text.charAt(0).toLowerCase() + text.slice(1) : text, line: x.line, isNew: !asPrinted(x.line) && !words.has(x.text.toLowerCase()) };
  }));
  const bodyOf = (paras, mark) => paras.map(pa => '<p>' + pa.map(x => (mark && x.isNew)
    ? `<span class="bf-live-new">${symbolsHtml(escapeHtml(x.text))}</span>` : symbolsHtml(escapeHtml(x.text))).join(', ') + '</p>').join('');
  // A Room has a text box for each door. A locked door has no abilities: its box says so, with what it prints
  // in pale ink under it. What the card has gained is written on its first unlocked door.
  if (kind === 'room') {
    // (Of a Room that is a copy of another: the doors of that one. Of one that is no Room now, no door is left.)
    const room = p._snapRoom || Battlefield.roomOf(p.id) || { faces: p.roomFaces, locked: p.roomFaces.map(() => false) }, copied = !!fs.copySource;
    const lines = room.faces.map((f, i) => _roomHalfAbilities(p, room.faces, i));
    const gained = abilities.filter(a => !lines.flat().includes(a) && !(printed.includes(a) && !copied));
    const carrier = Math.max(0, room.locked.findIndex(l => !l));
    return room.faces.map((f, i) => {
      const own = lines[i], locked = !!room.locked[i];
      const kept = locked ? [] : own.filter(a => abilities.includes(a));
      const extra = i === carrier ? gained : [];
      if (!locked && !copied && kept.length === own.length && !extra.length) return '';
      let body = locked
        ? '<p class="bf-live-none">Locked</p>' + (own.length ? `<div class="bf-live-locked">${bodyOf(parasOf(own, own), false)}</div>` : '') + bodyOf(parasOf(extra, []), true)
        : bodyOf(parasOf([...kept, ...extra], own).map(pa => pa.map(x => ({ ...x, isNew: extra.includes(x.line) }))), true);
      if (!body) body = '<p class="bf-live-none">No abilities</p>';
      return `<div class="bf-live-text bf-live-text-room bf-live-wait" data-half="${i}" data-max="3" style="font-size:3cqw">${body}</div>`;
    }).join('');
  }
  // A planeswalker's box is drawn anew, a row an ability, each loyalty cost on its shield (a mode goes in the row of its ability).
  if (kind === 'pw' || (kind === 'foot' && abilities.some(_isLoyaltyLine))) {
    const rows = [];
    for (const pa of parasOf(abilities)) {
      if (/^\u2022/.test(pa[0].text) && rows.length) rows[rows.length - 1].push(pa); else rows.push([pa]);
    }
    const row = (paras) => {
      const first = paras[0][0], m = _isLoyaltyLine(first.text) && /^\[?([^\dX]?)(\d+|X)\]?\s*:\s*/.exec(first.text);
      if (!m) return `<div class="bf-live-row"><div class="bf-live-words">${bodyOf(paras, true)}</div></div>`;
      const said = { ...first, text: first.text.slice(m[0].length) };
      return `<div class="bf-live-row bf-live-loyal">${loyaltyHtml(m[1], m[2])}<div class="bf-live-words">${bodyOf([[said, ...paras[0].slice(1)], ...paras.slice(1)], true)}</div></div>`;
    };
    if (kind === 'foot') return rows.map(row).join('');
    return `<div class="bf-live-ground"></div><div class="bf-live-text bf-live-text-pw bf-live-wait" data-max="4.4" style="font-size:3.6cqw">${
      rows.length ? rows.map(row).join('') : '<div class="bf-live-row"><p class="bf-live-none">No abilities</p></div>'}</div>`;
  }
  // A Saga's chapters and a Class's levels are laid out by the frame, and a
  // token without text prints no box: the print stays, and what the card gained is written on a strip on the
  // art. (A Saga or Class that has lost a printed ability is rewritten.)
  // (So are a leveler's bands.)
  const levels = bands && kind === 'line' && !namesItself && !fs.copySource && printed.every(a => own.band.has(a) || abilities.includes(a))
    && [...own.gives].every(([k, line]) => (fs.abilities || []).some(a => a === line || a.toLowerCase() === k));
  const framed = levels || ((kind === 'saga' || kind === 'class') && printed.every(a => abilities.includes(a)));
  if (kind === 'foot') return bodyOf(parasOf(abilities), true) || (printed.length ? '<p class="bf-live-none">No abilities</p>' : '');
  if (framed || (token && !column)) {
    const gained = abilities.filter(a => levels ? !asPrinted(a) : !printed.includes(a));
    if (!gained.length) return '';
    const paras = parasOf(gained, []);
    const chars = paras.reduce((n, pa) => n + pa.reduce((m, x) => m + x.text.length + 2, 0), 0);
    const narrow = kind === 'saga' || kind === 'class';
    const fsize = Math.max(LIVE_FONT_LEAST, Math.min(4.2, (narrow ? 15 : 22) / Math.sqrt(chars)));
    // (Its place is only known once the image is read, where the image is read.)
    return `<div class="bf-glass bf-live-gain bf-live-gain-${levels ? 'level' : kind}${levels ? '' : ' bf-live-wait'}" data-max="${fsize.toFixed(1)}" style="font-size:${fsize.toFixed(1)}cqw">${bodyOf(paras, false)}</div>`;
  }
  const paras = parasOf(abilities);
  // A battle's box is fitted once its image is read; the corner with the back face's P/T and the shield stays clear.
  if (kind === 'battle') {
    const inner = paras.length ? bodyOf(paras, true) : '<p class="bf-live-none">No abilities</p>';
    return `<div class="bf-live-text bf-live-text-battle bf-live-wait" data-max="3" style="font-size:3cqw"><i class="bf-live-notch-a"></i><i class="bf-live-notch-b"></i>${inner}</div>`;
  }
  if (kind === 'token97') {
    const inner = paras.length ? bodyOf(paras, true) : '<p class="bf-live-none">No abilities</p>';
    return `<div class="bf-live-text bf-live-text-t97 bf-live-wait" data-max="4.4" style="font-size:3.4cqw">${inner}</div>`;
  }
  // (A flip card's half has a low, wide box above its type bar.)
  if (kind.startsWith('flip')) {
    const inner = paras.length ? bodyOf(paras, true) : '<p class="bf-live-none">No abilities</p>';
    return `<div class="bf-live-text bf-live-text-flip bf-live-text-${kind} bf-live-wait" data-max="4.2" style="font-size:3.4cqw">${inner}</div>`;
  }
  // The largest font at which the paragraphs fit: the box is about 81cqw by 33cqw inside (75cqw on an old
  // frame, 36cqw wide for one page of a book), a character about half its font size wide.
  const old = _liveOldFrame(p), page = kind === 'line' ? _livePage(p) : '';
  const lens = paras.map(pa => pa.reduce((n, x) => n + x.text.length + 2, -2));
  let size = 4.8;
  for (; size > LIVE_FONT_LEAST; size -= 0.2) {
    const perLine = (page ? 36 : old ? 75 : 81) / (0.5 * size);
    const rows = lens.reduce((n, len) => n + Math.ceil(len / perLine), 0);
    if (rows * 1.15 * size + (paras.length - 1) * 0.45 * size <= 33) break;
  }
  const body = paras.length ? bodyOf(paras, true) : '<p class="bf-live-none">No abilities</p>';
  // The printed P/T box sits in the text box's corner: leave it clear (a prepare card's is on the spell's page)
  const side = kind === 'line' ? _liveSidePlates(p) : '';
  const tall = (p.printedPower == null || page === 'l' || side) ? side : ' bf-live-haspt';
  // Off the usual frame the box is only known once the image has been read
  return `<div class="bf-live-text${old ? ' bf-live-old' : ''}${tall}${(column || page) ? ' bf-live-wait' : ''}${page ? ' bf-live-page-' + page : ''}${kind === 'token03' ? ' bf-live-text-center' : ''}" style="font-size:${Math.max(LIVE_FONT_LEAST, size).toFixed(1)}cqw">${body}</div>`;
}

/* A card whose boxes are not in a place that can be read (a poster, a playing card, a paperback, a face-down card): its words are set on glass
   made of its own picture (ui-live-bg.js). A new power and toughness is a small piece of it. With a new type line or new text the lower part of
   the picture melts into glass with all the card says now: the print under it goes, so nothing is there twice. A new name does so at the top. */
function _glassHtml(p, fs) {
  const type = _liveTypeWords(p, fs), anew = type.changed || !!_liveTextBoxHtml(p, fs);
  const name = _liveNameChanged(p, fs) ? `<div class="bf-melt bf-melt-top"><i class="bf-melt-soft"></i><i class="bf-melt-deep"></i><div class="bf-melt-name"><span class="bf-live-new">${escapeHtml(fs.name || 'No name')}</span><span class="bf-melt-cost">${symbolsHtml(escapeHtml(fs.manaCost || ''))}</span></div></div>` : '';
  const shown = fs.power != null && fs.toughness != null && ((fs.types || []).includes('Creature') || (anew && p.printedPower != null)), changed = _livePtChanged(p, fs);
  const pt = shown ? `<span${changed ? ' class="bf-live-new"' : ''}>${escapeHtml(String(fs.power))}/${escapeHtml(String(fs.toughness))}</span>` : '';
  // (The melted foot takes the printed loyalty with it: it is written again, in its corner.)
  const sc = p.scryfallData || {}, loyalty = ((sc.card_faces || [])[p.activeFaceIndex || 0] || sc).loyalty, corner = pt || (loyalty && !p.isFaceDown && (fs.types || []).includes('Planeswalker') ? loyaltyHtml('', escapeHtml(String(loyalty))) : '');
  if (!anew) return name + (pt && changed ? `<div class="bf-glass bf-glass-pt">${pt}</div>` : '');
  return name + `<div class="bf-melt"><i class="bf-melt-soft"></i><i class="bf-melt-deep"></i><div class="bf-melt-type">${type.text}</div>`
    + `<div class="bf-live-text bf-melt-text">${_liveTextBoxHtml(p, fs, true)}</div>${corner ? `<div class="bf-melt-pt">${corner}</div>` : ''}</div>`;
}

function renderLivePatches(p, fs) {
  if (!_liveTextOn || !fs || p.isManualEffect || p.isSpell || p.isEmblem) return '';
  // (A colour indicator, the dot that starts the type line of a back face or a card with no mana cost: the line starts after it.)
  const sc = p.scryfallData || {};
  const face = (sc.card_faces || [])[p.activeFaceIndex || 0] || sc;
  const ind = (face.color_indicator || sc.color_indicator || []).length ? 1 : 0;
  const as = (force, build) => {
    _liveForce = force && { p, ...force };
    try { return build(); } finally { _liveForce = null; }
  };
  const build = () => {
    const text = _liveTextBoxHtml(p, fs);
    return _liveNameHtml(p, fs) + _liveTypeLineHtml(p, fs) + text + _livePtHtml(p, fs, text.includes('bf-live-text'));
  };
  const src = p.imageUri ? ` data-src="${escapeAttr(p.imageUri.replace('/small/', '/normal/'))}"` : '', kind = _liveKind(p);
  const glass = () => {
    const html = as({ kind: 'foot', spot: 'foot' }, () => _glassHtml(p, fs));
    return html && `<div class="bf-live bf-live-fallback"${p.isFaceDown ? '' : src} data-frame="glass" data-page="${_cardIsSideways(p) ? 'side' : _liveFlipped(p) ? 'half' : ''}">${html}</div>`;
  };
  if (kind === 'foot' || !src) return glass().replace(' bf-live-fallback', '');
  // Any frame but the usual one may turn out not to be where it is looked for: then the glass shows, which is built beside it. (A textless
  // printing has only its power and toughness and its type line to find.)
  const tried = kind !== 'line';
  const html = kind === 'showbare' ? as({ kind: 'foot', spot: 'foot' }, () => _liveTextBoxHtml(p, fs)) ? '' : as({ kind: 'foot', spot: 'foot', bare: true }, build)
    : as(kind === 'show' ? { kind: 'line', spot: 'line' } : kind === 'showpw' ? { kind: 'pw', spot: 'line' } : kind === 'showtoken' ? { kind: 'token', spot: 'foot' } : kind === 'showsaga' ? { kind: 'saga', spot: 'foot' } : null, build);
  if (!html) return glass().replace(' bf-live-fallback', '');
  // What ui-live-bg.js needs to read the card's own image
  const band = _levelBandOf(p, fs), frame = tried ? kind : _liveOldFrame(p) ? 'old' : (sc.frame || '2015');
  const page = kind === 'show' ? _livePage(p) || _liveOwnPlace(p) : kind === 'showbare' ? (sc.set === 'trk' ? 'panel' : '') : kind === 'line' ? (band ? 'v' + band.at : _livePage(p)) : '';
  const words = (p.printedAbilities || []).length && !(sc.textless && /^show/.test(kind));
  return `<div class="bf-live${tried ? ' bf-live-try' : ''}"${src} data-frame="${escapeAttr(frame)}" data-ind="${kind === 'showbare' ? +(p.printedTypes || []).includes('Land') : ind}" data-pt="${p.printedPower != null ? 1 : 0}" data-text="${words ? 1 : 0}" data-page="${page}"`
    + (/^show/.test(kind) ? ` data-line="${escapeAttr(face.type_line || sc.type_line || '')}"` : '') + (kind === 'line' && _liveNameChanged(p, fs) ? ` data-cost="${_liveCostSymbols(p)}"` : '') + `>${html}</div>` + (tried ? glass() : '');
}
/* [END: LIVE-PATCHES] */

// What clicking a card with a state-based action shows, by reason (the reasons are set on the card by renderBattlefield)
const _SBA_MESSAGES = {
  toughness: 'This creature has 0 or less toughness. As a state-based action, it must be put into the graveyard.',
  loyalty: 'This planeswalker has no loyalty counters on it. As a state-based action, it must be put into the graveyard.',
  saga: 'This Saga has lore counters equal to or greater than its final chapter number. As a state-based action (rule 704.5s), it must be sacrificed.',
  world: 'This permanent is not the newest with the supertype world. As a state-based action (rule 704.5k, the "world rule"), it must be put into its owner\'s graveyard.',
  role: 'This Aura is a Role, and its controller has a newer Role on the same permanent. As a state-based action (rule 704.5z), it must be put into its owner\'s graveyard.',
  'creature-attached': 'This permanent is a creature and was attached to another object. As a state-based action (rule 704.5p), it has become unattached and remains on the battlefield.',
  'aura-unattached': 'This Aura is not attached to a legal permanent or player. As a state-based action (rule 704.5m), it must be put into its owner\'s graveyard.',
};

/* A press on a card, of the battlefield or of another zone (`key`: ui-zones.js). With a mouse
   it selects the card, and a press on the selected card opens the menu, as a right-click on any does. */
function pressCard(event, key) {
  dropFirstHint();
  const zone = !!zoneRef(key);
  const selected = zone ? !!zoneSelection() && _zoneSel.key === key : Battlefield.inspectedId === key;
  if (!selected) { if (zone) selectZoneCard(key); else selectPermanent(key); }
  if (!isPhoneLayout()) { if (selected) openCardMenu(event, key); return; }
  // On a phone a press only shows the card, in the strip at the top; what can be done with it is in the menu it opens when it is held
  // (ui-card-drag.js). What still waits for an answer asks for it. Pressed again, a card opens its details.
  if (!zone && phoneChoiceItems(key).open && _askNext(key, [])) return;
  if (selected) showPhoneView('layers');
}

function cardContextMenu(event, key) {
  event.preventDefault();
  event.stopPropagation();
  if (event.pointerType === 'touch' || cardDragOn()) return;   // (a finger held on a card picks it up: ui-card-drag.js)
  openCardMenu(event, key);
}

function selectPermanent(id) {
  selectInspected(id);

  // Show SBA warnings after render
  const card = document.querySelector(`.bf-card[data-id="${id}"]`);
  if (card?.dataset.sba) {
    const reasons = card.dataset.sba.split(',').filter(Boolean);
    if (reasons.length) {
      const perm = Battlefield.getPermById(id);
      const fs = Battlefield.getAllFinalStates().get(id), msgs = [];
      // (By the name on the card and its letter, as there may be two of them.)
      const called = perm && [_stateName(fs, perm), perm.label].filter(Boolean).join(' ');
      if (reasons.includes('legend')) {
        msgs.push(`There are two or more legendary permanents named "${perm ? perm.name : '?'}" on the battlefield. As a state-based action, you must put all but one into the graveyard. Note: this does NOT count as sacrificing.`);
      }
      for (const reason of ['world', 'role', 'toughness', 'loyalty', 'saga', 'creature-attached', 'aura-unattached']) {
        if (reasons.includes(reason)) msgs.push(_SBA_MESSAGES[reason].replace(/^This (?:creature|planeswalker|Saga|permanent|Aura)/, m => called || m));
      }
      // Use a non-blocking notification (small toast at top of battlefield)
      _showSBAToast(msgs.join('\n\n'));
    }
  }
}

function _showSBAToast(msg, variant) {
  let toast = document.getElementById('sba-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'sba-toast';
    toast.className = 'sba-toast';
  }
  // Over the battlefield; on a phone over whichever panel is showing.
  const host = isPhoneLayout() ? document.body : document.getElementById('battlefield').parentElement;
  if (toast.parentElement !== host) { host.prepend(toast); toast.offsetHeight; }
  toast.textContent = msg;
  sayAloud(msg);
  toast.classList.toggle('sba-toast-success', variant === 'success');
  toast.classList.add('sba-toast-visible');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.remove('sba-toast-visible'), 8000);
}

function toggleTapped(id) {
  const against = Battlefield.againstRules(id, 'untap');
  if (Battlefield.toggleTapped(id)) { _evaluateAndRender(); saidAgainst(against); }
}

/* Something was done by hand that the rules don't allow: it is done, and why it would not be is said.
   `against` is what Battlefield.againstRules answered before it was done ('' for nothing). */
function saidAgainst(against) {
  if (against) _showSBAToast(`Done, but by the rules ${against}.`);
}

function toggleAttacking(id) {
  const against = Battlefield.againstRules(id, 'attack');
  if (Battlefield.toggleAttacking(id) === false) return;
  _evaluateAndRender();
  saidAgainst(against);
}

// Which player an attacking creature is attacking: every player but its controller.
function renderAttackedPlayerSelect(p) {
  const ctrl = p.controller || p.owner || 'player_0';
  const others = Battlefield.players.filter(pl => pl.id !== ctrl);
  if (!others.length) return '';
  const attacked = _attackedPlayerId(p);
  return `<select class="bf-card-attack-select" aria-label="Player it attacks" title="Which player this creature is attacking" onclick="event.stopPropagation()" onchange="setAttackingPlayer('${p.id}', this.value)">${
    others.map(pl => `<option value="${escapeAttr(pl.id)}"${pl.id === attacked ? ' selected' : ''}>Attacking ${escapeHtml(pl.name)}</option>`).join('')}</select>`;
}

// Which attacker a blocking creature blocks: the creatures attacking its controller. Several may block the same attacker; "for each creature blocking it" counts them.
function renderBlockedAttackerSelect(p) {
  const states = Battlefield.getAllFinalStates();
  const ids = Battlefield._attackersOnBlocker(p.id, states);
  if (!ids.length) return '';
  return `<select class="bf-card-attack-select" aria-label="Attacker it blocks" title="Which attacking creature this creature blocks" onclick="event.stopPropagation()" onchange="setBlockedAttacker('${p.id}', this.value)">${
    ids.map(id => {
      const a = Battlefield.getPermById(id), st = states.get(id);
      const name = _stateName(st, a) + (a.label ? ' ' + a.label : '');
      return `<option value="${escapeAttr(id)}"${id === p.blockingId ? ' selected' : ''}>Blocking ${escapeHtml(name)}</option>`;
    }).join('')}</select>`;
}

function toggleBlocking(id) {
  const against = Battlefield.againstRules(id, 'block');
  if (Battlefield.toggleBlocking(id) === false) return;
  _evaluateAndRender();
  saidAgainst(against);
}

function flipCard(id) {
  const against = Battlefield.againstRules(id, 'transform');
  if (Battlefield.transform(id)) { _evaluateAndRender(); saidAgainst(against); }
}

function setFaceDown(permId, mode) {
  // (To manifest or cloak is to put the card there face down, which any card can be.)
  const against = /^(?:morph|plain)$/.test(mode || 'morph') ? Battlefield.againstRules(permId, 'down') : '';
  if (Battlefield.turnDown(permId, mode)) { renderAll(); saidAgainst(against); }
}

/* Phasing (CR 702.26): a phased-out permanent is treated as though it doesn't exist; what is
   attached to it phases out and in with it (Battlefield.setPhasedOut). */
function togglePhased(permId) {
  const against = Battlefield.againstRules(permId, 'phaseIn');
  if (Battlefield.togglePhased(permId)) { renderAll(); saidAgainst(against); }
}

function turnFaceUp(permId) {
  const against = Battlefield.againstRules(permId, 'up');
  if (Battlefield.turnUp(permId)) { renderAll(); saidAgainst(against); }
}
/* [END: BATTLEFIELD-UI] */
