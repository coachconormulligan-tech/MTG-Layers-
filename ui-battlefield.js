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

/* The widest a card can be. On a phone: whole on the screen, between the players and the foot (Conor, 2026-12-25). */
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

/* Two cards beside each other on a phone (Conor, 2026-12-27), more on a tablet or a phone on its side. */
function _phoneCardSize() {
  const room = document.documentElement.clientWidth - 24, across = Math.max(2, Math.round(room / 190));
  return Math.floor((room - 10 * (across - 1)) / across);
}

/* The width cards are drawn at: the slider's, or where it was never used the usual one. */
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
    if (stackPerms && stackPerms.length >= 2) {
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
    const _live = renderLivePatches(p, _cardFs);
    const _imgSrc = (p.imageUri && _live.includes('data-src=')) ? p.imageUri.replace('/small/', '/normal/') : _bfCardImage(p.imageUri);
    return `
    <div class="bf-card ${isSelected ? 'bf-card-selected' : ''} ${hasSBA ? 'bf-card-sba' : ''} ${(p.isManualEffect || p.isSpell) ? 'bf-card-spell' : ''} ${p.tapped ? 'bf-card-tapped' : ''} ${_cardIsSideways(p) ? 'bf-card-sideways' : ''} ${p.isFaceDown ? 'bf-card-facedown' : ''} ${p.phasedOut ? 'bf-card-phased' : ''}" data-id="${p.id}" data-sba="${sbaReasons.join(',')}" onclick="pressCard(event, '${p.id}')" oncontextmenu="cardContextMenu(event, '${p.id}')">
      ${p.imageUri ? `<img src="${_imgSrc}" alt="${escapeAttr(p.name)}" class="bf-card-img${_liveFlipped(p) ? ' bf-card-img-turned' : ''}" draggable="false" decoding="sync">` : `<div class="bf-card-no-img"><span>${escapeHtml(p.name)}</span></div>`}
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
      ${p.imageUri ? `<img src="${p.imageUri}" alt="${escapeAttr(p.name)}" class="bf-card-img" draggable="false" decoding="sync">` : `<div class="bf-card-no-img"><span>${escapeHtml(p.name)}</span></div>`}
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


function hasTargetedEffects(permId) {
  return Battlefield.effects.some(e => e.sourceId === permId && e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect);
}

// The counters with a token of their own in SVGs/, written by SVGs/_generate_icons.py (which prints this line). Any other is a text badge.
const COUNTER_ICON_SET = new Set(["acorn","aegis","age","aim","arrow","arrowhead","awakening","bait","blaze","blessing","blight","blood","bloodline","bloodstain","book","bore","bounty","brain","bribery","brick","burden","cage","carrion","cell","charge","chorus","coin","collection","component","conqueror","contested","contract","corpse","corruption","crank","credit","croak","crystal","cube","currency","death","deathtouch","decayed","defender","defense","delay","depletion","descent","despair","devotion","discovery","divinity","doom","double-strike","dread","dream","duty","echo","egg","elixir","ember","energy","enlightened","eon","eruption","everything","exalted","experience","exposure","eyeball","eyestalk","fade","fate","feather","feeding","fellowship","fetch","filibuster","film","finality","fire","first-strike","flame","flash","flood","flying","foreshadow","fungus","fury","fuse","gem","ghostform","glyph","gold","growth","hack","harmony","haste","hatching","hatchling","healing","hexproof","hexproof-black","hexproof-blue","hexproof-green","hexproof-red","hexproof-white","hit","hone","hoofprint","hope","hour","hourglass","hunger","husk","ice","immunity","impostor","incarnation","incubation","indestructible","infection","influence","ingenuity","ingredient","intel","intervention","invasion","invitation","isolation","javelin","judgment","keyword","ki","kick","knickknack","knowledge","landmark","level","lifelink","loot","lore","loyalty","luck","lure","magnet","manabond","manifestation","mannequin","mask","matrix","memory","menace","midway","mine","mining","mire","music","muster","necrodermis","nest","net","night","odor","oil","omen","ore","page","pain","palliation","paralyzation","pause","peace","petal","petrification","phylactery","phyresis","pin","plague","plan","plot","point","poison","polyp","possession","pressure","prey","promotion","pupa","quest","rad","rally","reach","recording","refine","rejection","reprieve","rev","revival","ribbon","ritual","rope","rust","scream","scroll","shadow","shell","shield","shred","silver","sin","skewer","skull","sleep","sleight","slime","slumber","soot","soul","spark","spite","spooky","spore","stash","storage","story","strife","study","stun","supply","suspect","takeover","task","theft","ticket","tide","time","tower","training","training-swords","trample","trap","treasure","unity","unlock","valor","velocity","verse","vigilance","vitality","void","volatile","vortex","vow","voyage","wage","ward","winch","wind","wish","wreck"]);

// Bump when the tokens are written again: their names stay the same, so only this makes a browser load them anew.
const ICON_VER = 23;

/* The tokens that have a number in them, as printed: the dark octagon of the punchcards with +1/+1 on it, the loyalty and defense of the card's
   frame, a Saga's chapter, the level arrow. [outline, where the number's middle is, how wide it may be] */
const _TOKEN_SHAPES = {
  pt: ['50,2 83.9,16.1 98,50 83.9,83.9 50,98 16.1,83.9 2,50 16.1,16.1'],
  loyalty: ['3,20 20,18 34,8 50,18 66,8 80,18 97,20 92,42 96,66 72,74 50,93 28,74 4,66 8,42', 50, 47, 64],
  defense: ['50,2 63,16 82,12 85,31 98,46 87,62 86,84 65,84 50,98 35,84 14,84 13,62 2,46 15,31 18,12 37,16', 50, 50, 60],
  lore: ['50,2 92,26 92,74 50,98 8,74 8,26', 50, 50, 58],
  level: ['2,18 68,18 98,50 68,82 2,82', 42, 50, 56],
};
const _roman = (n) => n > 0 && n < 40 ? 'X'.repeat(n / 10) + ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'][n % 10] : String(n);

function _numberedToken(kind, text) {
  const [outline, x, y, wide] = _TOKEN_SHAPES[kind];
  const size = Math.min(56, wide / (text.length * (kind === 'lore' ? .5 : .57)));
  return `<svg class="bf-counter-tok-img" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">`
    + `<polygon points="${outline}" fill="#111115" stroke="#fff" stroke-width="4" stroke-linejoin="round"/>`
    + `<text x="${x}" y="${(y + size * .355).toFixed(1)}" font-size="${size.toFixed(1)}" font-weight="800" text-anchor="middle" fill="#fff"${kind === 'lore' ? ' font-family="Georgia,serif"' : ''}>${text}</text></svg>`;
}

/* +1/+1 as it is written on a card: the first number up and to the left of the slash, the second down and to the right. */
function _ptToken(sign, power, toughness) {
  const size = Math.min(39, 84 / (Math.max(power.length, toughness.length) + 1));
  const number = (x, y, n) => `<text x="${x}" y="${(y + size * .355).toFixed(1)}" font-size="${size.toFixed(1)}" font-weight="800" text-anchor="middle" fill="#fff" stroke="#111115" stroke-width="7" stroke-linejoin="round" paint-order="stroke">${sign}${n}</text>`;
  return `<svg class="bf-counter-tok-img" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">`
    + `<polygon points="${_TOKEN_SHAPES.pt[0]}" fill="#111115" stroke="#fff" stroke-width="4" stroke-linejoin="round"/>`
    + `<path d="M27 72 L73 28" stroke="#fff" stroke-width="4.5" stroke-linecap="round"/>` + number(36, 32, power) + number(63, 69, toughness) + '</svg>';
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

  const side = (cls, list) => list.length ? `<div class="bf-card-counters-${cls}">${list.map(makeBadge).join('')}</div>` : '';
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
let _liveForce = null;      // { p, kind, spot }: one card built as another kind (see renderLivePatches)
function _liveTypeSpot(p) {
  if (_liveForce && _liveForce.p === p) return _liveForce.spot;
  const c = p.scryfallData || {};
  if (p.isFaceDown || p.isToken || c.full_art || c.textless || c.border_color === 'borderless') return 'foot';
  if ((c.frame_effects || []).includes('showcase')) return 'foot';
  if (!['normal', 'transform', 'modal_dfc', 'meld', 'adventure', 'prepare', 'mutate', 'prototype', 'leveler'].includes(c.layout || 'normal')) return 'foot';
  if ((p.printedSubtypes || []).some(t => t === 'Saga' || t === 'Class' || t === 'Case' || t === 'Room')) return 'foot';
  if ((p.printedTypes || []).includes('Battle')) return 'foot';
  return 'line';
}

// Which frame the card's image has, for the live patches: 'line' (the usual one); a frame whose type bar
// ui-live-bg.js finds in the image ('pw', 'token', 'token03' (the 2004-2014 token frame), 'saga', 'class');
// a frame read from measured places ('room', 'battle', 'token97'); or 'foot' (anything else: drawn boxes only).
function _liveKind(p) {
  if (_liveForce && _liveForce.p === p) return _liveForce.kind;
  const c = p.scryfallData || {};
  if (p.isFaceDown) return 'foot';
  const plain = !c.full_art && !c.textless && c.border_color !== 'borderless' && !(c.frame_effects || []).includes('showcase');
  if (_liveTypeSpot(p) === 'line') return (p.printedTypes || []).includes('Planeswalker') ? ((c.frame === '2015' || c.frame === '2003') ? 'pw' : 'foot') : 'line';
  // The token frame of 2004 to 2014 (Scryfall calls some of them full-art)
  if (p.isToken && c.frame === '2003' && c.layout === 'token' && !c.textless && c.border_color !== 'borderless') return 'token03';
  // The promo tokens of 2001 to 2003: the lower part of the 1997 card frame
  if (p.isToken && c.frame === '1997' && c.layout === 'token' && ['mpr', 'pr2', 'p03'].includes(c.set)) return 'token97';
  // A showcase, borderless or full-art printing may still have its boxes in the usual places: tried as the
  // usual frame once its image is read ('show'), the drawn boxes kept as fallback. (An Adventure, Omen or
  // prepare card is tried with only its own page of the book: the showcase frames of eld, woe, tdm and hob
  // keep the book in the usual place.)
  if (!plain && c.frame === '2015' && !c.textless && !p.isToken
      && ['normal', 'transform', 'modal_dfc', 'meld', 'mutate', 'prototype', 'leveler', 'adventure', 'prepare'].includes(c.layout || 'normal')
      && !(p.printedSubtypes || []).some(t => t === 'Saga' || t === 'Class' || t === 'Case' || t === 'Room')
      && !(p.printedTypes || []).some(t => t === 'Battle' || t === 'Planeswalker')) return 'show';
  // (The same for a Saga: tried as the Saga frame.)
  if (!plain && c.frame === '2015' && !c.textless && !p.isToken && !p.isFaceDown && c.layout === 'saga') return 'showsaga';
  // (And for a token: Scryfall calls most vanilla tokens of 2019 to 2021 full-art, and a few textless.)
  if (!plain && c.frame === '2015' && p.isToken && (c.layout === 'token' || !c.layout)) return 'showtoken';
  // (A double-faced token's side is a token frame too, or the dark back of a card that transforms.)
  if (c.frame === '2015' && p.isToken && c.layout === 'double_faced_token') return 'showtoken';
  // A textless printing has no text box, but most creatures print their P/T on the usual plate and some a
  // type line on a dark bar near the foot: tried with those rewritten in place ('showbare').
  if (c.textless && c.frame === '2015' && !p.isToken && !(p.printedSupertypes || []).includes('Basic')
      && ['normal', 'transform', 'modal_dfc', 'meld'].includes(c.layout || 'normal')
      && !(p.printedTypes || []).some(t => t === 'Battle' || t === 'Planeswalker')) return 'showbare';
  // A flip card (Kamigawa): each half has its own small text box, type bar and P/T; a flipped one is shown
  // turned around ('...b'). (Two were reprinted on the 2015 frame, with the halves in other places.)
  if (c.layout === 'flip' && plain && !p.isToken && p.isTransformable && (c.frame === '2003' || c.frame === '2015')) return (c.frame === '2003' ? 'flip03' : 'flip15') + (_liveFlipped(p) ? 'b' : '');
  if (!plain || c.frame !== '2015') return 'foot';
  if (p.isRoom && p.roomFaces && c.layout === 'split') return 'room';
  if ((p.printedTypes || []).includes('Battle')) return 'battle';
  if (p.isToken && (c.layout === 'token' || !c.layout)) return 'token';
  // (A Saga that transforms is filed as "transform": its front has the Saga frame.)
  if (c.layout === 'saga' || (c.layout === 'transform' && (p.printedSubtypes || []).includes('Saga'))) return 'saga';
  if (c.layout === 'class' || c.layout === 'case') return 'class';     // a Case has the Class frame: art left, text right
  return 'foot';
}

// A flip card that has been flipped is shown turned around, so the half it now is reads upright.
function _liveFlipped(p) {
  return (p.scryfallData || {}).layout === 'flip' && !!p.isTransformable && (p.activeFaceIndex || 0) === 1 && !p.isFaceDown;
}

// A card whose text box is an open book: its own rules on one page, the spell it carries on the other.
// 'r': an Adventure or Omen (own rules on the right page); 'l': a prepare card (left); '' for any other card.
function _livePage(p) {
  const lay = (p.scryfallData || {}).layout;
  return lay === 'adventure' ? 'r' : lay === 'prepare' ? 'l' : lay === 'mutate' ? 'm' : '';   // ('m': one page, in two shades)
}

// The 1993 and 1997 frames print the type line and P/T in white straight on the frame, and their text box is narrower.
function _liveOldFrame(p) {
  const f = (p.scryfallData || {}).frame;
  return f === '1993' || f === '1997';
}

function _liveTypeLineHtml(p, fs) {
  const same = (a, b) => a.length === b.length && a.every(t => b.includes(t));
  const sup = fs.supertypes || [], typ = fs.types || [], sub = fs.subtypes || [];
  const pSup = p.printedSupertypes || [], pTyp = p.printedTypes || [], pSub = p.printedSubtypes || [];
  if (same(sup, pSup) && same(typ, pTyp) && same(sub, pSub)) return '';
  const tok = (t, printed) => printed.includes(t) ? escapeHtml(t) : `<span class="bf-live-new">${escapeHtml(t)}</span>`;
  const left = [...sup.map(t => tok(t, pSup)), ...typ.map(t => tok(t, pTyp))];
  if (_liveKind(p) === 'token') left.unshift('Token');          // as the token's own type line prints it
  // "Every creature type" / "every land type" as one phrase, like the inspector's chip
  let subs = sub, all = [];
  const cat = TypeCatalog;
  if (fs.isAllCreatureTypes) {
    const every = cat.everyCreatureType();
    subs = subs.filter(t => !every.has(t));
    all.push('<span class="bf-live-new">All creature types</span>');
  }
  if (fs.isAllLandTypes && cat.landTypes && cat.landTypes.size) {
    subs = subs.filter(t => !cat.officialSubtypes.land.has(t));
    all.push('<span class="bf-live-new">All land types</span>');
  }
  const right = [...all, ...subs.map(t => tok(t, pSub))];
  const text = left.join(' ') + (right.length ? ' — ' + right.join(' ') : '');
  const spot = _liveTypeSpot(p);
  // A Room's type bar is dark with white words, across both doors
  if (_liveKind(p) === 'room') return `<div class="bf-live-type bf-live-type-room bf-live-light bf-live-wait">${text || 'No types'}</div>`;
  if (_liveKind(p) === 'battle') return `<div class="bf-live-type bf-live-type-battle bf-live-wait">${text || 'No types'}</div>`;
  // A promo token of 2001 to 2003 prints it in white on its coloured panel
  if (_liveKind(p) === 'token97') return `<div class="bf-live-type bf-live-type-t97 bf-live-light bf-live-wait">${text || 'No types'}</div>`;
  if (_liveKind(p).startsWith('flip')) return `<div class="bf-live-type bf-live-type-flip bf-live-type-${_liveKind(p)} bf-live-wait">${text || 'No types'}</div>`;
  const look = spot === 'foot' ? ' bf-live-drawn' : _liveOldFrame(p) ? ' bf-live-light' : '';
  return `<div class="bf-live-type bf-live-type-${spot}${look}">${text || 'No types'}</div>`;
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

// (rewritten: its text box is, and with it a leveler's boxes are empty.)
function _livePtHtml(p, fs, rewritten) {
  if (!(fs.types || []).includes('Creature')) return '';
  const pw = fs.power, tg = fs.toughness;
  if (pw == null || tg == null) return '';
  // A printed "*" is kept as 0, so a characteristic-defining value always shows.
  const band = _levelBandOf(p, fs) || { power: p.printedPower, toughness: p.printedToughness };
  if (!p.isFaceDown && pw === band.power && tg === band.toughness && !(band.at != null && rewritten)) return '';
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
function _liveTextBoxHtml(p, fs) {
  // (A planeswalker keeps its print: its loyalty costs are part of the frame.)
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
  if (kind !== 'room' && !namesItself && abilities.every(asPrinted) && printed.every(a => own.band.has(a) || abilities.includes(a))) return '';
  // Paragraphs in the order a card prints them, what it has gained among its own (cards-textbox.js). A keyword is new unless the print has it.
  const words = new Set(printed.filter(a => _isKeywordLine(a) && !(bands && own.band.has(a))).flatMap(_abilitiesOnLine).map(w => w.toLowerCase()));
  const parasOf = (list, ownLines = fs.allPrintedAbilities) => textBoxParagraphs(list, ownLines).map(para => para.map((x, i) => {
    const text = _replaceThisCard(x.text, name).replace(/\s+([.,;])/g, '$1');
    return { text: i ? text.charAt(0).toLowerCase() + text.slice(1) : text, line: x.line, isNew: !asPrinted(x.line) && !words.has(x.text.toLowerCase()) };
  }));
  const bodyOf = (paras, mark) => paras.map(pa => '<p>' + pa.map(x => (mark && x.isNew)
    ? `<span class="bf-live-new">${symbolsHtml(escapeHtml(x.text))}</span>` : symbolsHtml(escapeHtml(x.text))).join(', ') + '</p>').join('');
  // A Room has a text box for each door. A locked door has no abilities: its box says so, with what it prints
  // in pale ink under it. What the card has gained is written on its first unlocked door.
  if (kind === 'room') {
    // (Of a Room that is a copy of another: the doors of that one. Of one that is no Room now, no door is left.)
    const room = Battlefield.roomOf(p.id) || { faces: p.roomFaces, locked: p.roomFaces.map(() => false) }, copied = !!fs.copySource;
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
      return `<div class="bf-live-text bf-live-text-room bf-live-wait" data-half="${i}" data-max="3" data-min="1.6" style="font-size:3cqw">${body}</div>`;
    }).join('');
  }
  // A planeswalker's loyalty costs, a Saga's chapters and a Class's levels are laid out by the frame, and a
  // token without text prints no box: the print stays, and what the card gained is written on a strip on the
  // art. (A Saga or Class that has lost a printed ability is rewritten.)
  // (So are a leveler's bands.)
  const levels = bands && kind === 'line' && !namesItself && !fs.copySource && printed.every(a => own.band.has(a) || abilities.includes(a))
    && [...own.gives].every(([k, line]) => (fs.abilities || []).some(a => a === line || a.toLowerCase() === k));
  const framed = levels || ((kind === 'saga' || kind === 'class') && printed.every(a => abilities.includes(a)));
  // A frame whose boxes are not read from the image (full-art, borderless, showcase, face-down) keeps its
  // print too and gets the same strip: beside the art on a Saga, Class or Case, else across it.
  if (kind === 'pw' || kind === 'foot' || framed || (token && !column)) {
    const gained = abilities.filter(a => levels ? !asPrinted(a) : !printed.includes(a));
    if (!gained.length) return '';
    const paras = parasOf(gained, []);
    const chars = paras.reduce((n, pa) => n + pa.reduce((m, x) => m + x.text.length + 2, 0), 0);
    const lay = (p.scryfallData || {}).layout;
    // (A Class with drawn boxes is a borderless one: its text is not in the right half, so the strip goes across.)
    const place = levels ? 'foot' : kind !== 'foot' ? kind : p.isFaceDown ? 'foot' : lay === 'saga' ? 'saga' : 'foot';
    const narrow = place === 'saga' || place === 'class';
    const fsize = Math.max(narrow ? 2.6 : 3, Math.min(4.2, (narrow ? 15 : 22) / Math.sqrt(chars)));
    // (Its place is only known once the image is read, where the image is read.)
    return `<div class="bf-live-gain bf-live-gain-${place}${kind === 'foot' || levels ? '' : ' bf-live-wait'}" style="font-size:${fsize.toFixed(1)}cqw;--plate:${_livePlateColor(p)}">${bodyOf(paras, false)}</div>`;
  }
  const paras = parasOf(abilities);
  // A battle's box is fitted once its image is read; the corner with the back face's P/T and the shield stays clear.
  if (kind === 'battle') {
    const inner = paras.length ? bodyOf(paras, true) : '<p class="bf-live-none">No abilities</p>';
    return `<div class="bf-live-text bf-live-text-battle bf-live-wait" data-max="3" data-min="1.6" style="font-size:3cqw"><i class="bf-live-notch-a"></i><i class="bf-live-notch-b"></i>${inner}</div>`;
  }
  if (kind === 'token97') {
    const inner = paras.length ? bodyOf(paras, true) : '<p class="bf-live-none">No abilities</p>';
    return `<div class="bf-live-text bf-live-text-t97 bf-live-wait" data-max="4.4" data-min="1.8" style="font-size:3.4cqw">${inner}</div>`;
  }
  // (A flip card's half has a low, wide box above its type bar.)
  if (kind.startsWith('flip')) {
    const inner = paras.length ? bodyOf(paras, true) : '<p class="bf-live-none">No abilities</p>';
    return `<div class="bf-live-text bf-live-text-flip bf-live-text-${kind} bf-live-wait" data-max="4.2" data-min="1.6" style="font-size:3.4cqw">${inner}</div>`;
  }
  // The largest font at which the paragraphs fit: the box is about 81cqw by 33cqw inside (75cqw on an old
  // frame, 36cqw wide for one page of a book), a character about half its font size wide.
  const old = _liveOldFrame(p), page = kind === 'line' ? _livePage(p) : '';
  const lens = paras.map(pa => pa.reduce((n, x) => n + x.text.length + 2, -2));
  let size = 4.8;
  for (; size > 2.6; size -= 0.2) {
    const perLine = (page ? 36 : old ? 75 : 81) / (0.5 * size);
    const rows = lens.reduce((n, len) => n + Math.ceil(len / perLine), 0);
    if (rows * 1.15 * size + (paras.length - 1) * 0.45 * size <= 33) break;
  }
  const body = paras.length ? bodyOf(paras, true) : '<p class="bf-live-none">No abilities</p>';
  // The printed P/T box sits in the text box's corner: leave it clear (a prepare card's is on the spell's page)
  const side = kind === 'line' ? _liveSidePlates(p) : '';
  const tall = (p.printedPower == null || page === 'l' || side) ? side : ' bf-live-haspt';
  // Off the usual frame the box is only known once the image has been read
  return `<div class="bf-live-text${old ? ' bf-live-old' : ''}${tall}${(column || page) ? ' bf-live-wait' : ''}${page ? ' bf-live-page-' + page : ''}${kind === 'token03' ? ' bf-live-text-center' : ''}"${page ? ' data-min="1.8"' : ''} style="font-size:${size.toFixed(1)}cqw">${body}</div>`;
}

function renderLivePatches(p, fs) {
  if (!_liveTextOn || !fs || p.isManualEffect || p.isSpell || p.isEmblem) return '';
  // (A colour indicator, the dot that starts the type line of a back face or a card with no mana cost: the line starts after it.)
  const sc = p.scryfallData || {};
  const face = (sc.card_faces || [])[p.activeFaceIndex || 0] || sc;
  const ind = (face.color_indicator || sc.color_indicator || []).length ? 1 : 0;
  const build = () => {
    const text = _liveTextBoxHtml(p, fs);
    return _liveNameHtml(p, fs) + _liveTypeLineHtml(p, fs) + text + _livePtHtml(p, fs, text.includes('bf-live-text'));
  };
  // A showcase or borderless printing is built twice: as the usual frame (shown if ui-live-bg.js finds its
  // boxes in the usual places) and with drawn boxes (shown if it does not).
  const tried = _liveKind(p);
  if (tried === 'show' || tried === 'showsaga' || tried === 'showtoken' || tried === 'showbare') {
    let asLine = '', asFoot = '';
    try {
      _liveForce = tried === 'show' ? { p, kind: 'line', spot: 'line' } : tried === 'showbare' ? { p, kind: 'foot', spot: 'foot', bare: true }
        : { p, kind: tried === 'showtoken' ? 'token' : 'saga', spot: 'foot' };
      asLine = build();
      _liveForce = { p, kind: 'foot', spot: 'foot' }; asFoot = build();
    } finally { _liveForce = null; }
    if (!asLine && !asFoot) return '';
    if (!p.imageUri) return asFoot ? `<div class="bf-live">${asFoot}</div>` : '';
    const pt = p.printedPower != null;
    return `<div class="bf-live bf-live-try" data-src="${escapeAttr(p.imageUri.replace('/small/', '/normal/'))}" data-frame="${tried}" data-ind="${tried === 'showbare' ? ((p.printedTypes || []).includes('Land') ? 1 : 0) : ind}" data-pt="${pt ? 1 : 0}" data-text="${(p.printedAbilities || []).length && !sc.textless ? 1 : 0}" data-page="${tried === 'show' ? _livePage(p) : ''}">${asLine}</div>`
      + `<div class="bf-live bf-live-fallback">${asFoot}</div>`;
  }
  const html = build();
  if (!html) return '';
  // What ui-live-bg.js needs to read the card's own image: only for a frame whose boxes are in the usual places.
  const kind = _liveKind(p);
  const usual = kind !== 'foot' && p.imageUri;
  const hasPt = p.printedPower != null, band = _levelBandOf(p, fs);
  const frame = (kind === 'pw' && sc.frame === '2003') ? 'pw03' : kind !== 'line' ? kind : _liveOldFrame(p) ? 'old' : ((p.scryfallData || {}).frame || '2015');
  const attrs = usual
    ? ` data-src="${escapeAttr(p.imageUri.replace('/small/', '/normal/'))}" data-frame="${escapeAttr(frame)}" data-ind="${ind}" data-pt="${hasPt ? 1 : 0}" data-text="${(p.printedAbilities || []).length ? 1 : 0}" data-page="${kind !== 'line' ? '' : band ? 'v' + band.at : _livePage(p)}"${kind === 'line' && _liveNameChanged(p, fs) ? ` data-cost="${_liveCostSymbols(p)}"` : ''}`
    : '';
  return `<div class="bf-live"${attrs}>${html}</div>`;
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
  // (ui-card-drag.js; Conor, 2026-12-27). What still waits for an answer asks for it. Pressed again, a card opens its details.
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
  if (card && card.dataset.sba) {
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

function _bfCommit() {
  Battlefield.evaluate();
  renderAll();
}

function removePermanent(id) {
  Battlefield.removePermanent(id);
  _bfCommit();
}

function toggleTapped(id) {
  const against = Battlefield.againstRules(id, 'untap');
  if (Battlefield.toggleTapped(id)) { _bfCommit(); saidAgainst(against); }
}

/* Something was done by hand that the rules don't allow: it is done, and why it would not be is said (Conor, 2026-12-28).
   `against` is what Battlefield.againstRules answered before it was done ('' for nothing). */
function saidAgainst(against) {
  if (against) _showSBAToast(`Done, but by the rules ${against}.`);
}

function toggleAttacking(id) {
  const against = Battlefield.againstRules(id, 'attack');
  if (Battlefield.toggleAttacking(id) === false) return;
  _bfCommit();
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

// Which attacker a blocking creature blocks: the creatures attacking its controller (Conor,
// 2026-12-05). Several may block the same attacker; "for each creature blocking it" counts them.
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

function setBlockedAttacker(id, attackerId) {
  Battlefield.setBlockedAttacker(id, attackerId);
  _bfCommit();
}

function setAttackingPlayer(id, playerId) {
  Battlefield.setAttackingPlayer(id, playerId);
  _bfCommit();
}

function toggleBlocking(id) {
  const against = Battlefield.againstRules(id, 'block');
  if (Battlefield.toggleBlocking(id) === false) return;
  _bfCommit();
  saidAgainst(against);
}

function flipCard(id) {
  const against = Battlefield.againstRules(id, 'transform');
  if (Battlefield.transform(id)) { _bfCommit(); saidAgainst(against); }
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
