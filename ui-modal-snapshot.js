/* ui-modal-snapshot.js — Board snapshot popup (camera button on spells/abilities).
   Shows the captured _firedAtSnapshot states. Extracted from ui-modals.js. */

/* Inline camera SVG button, styled like the top-right header icons. */
function _renderSnapshotCameraBtn(permId) {
  return `<button class="header-icon-button insp-snapshot-btn"
      onclick="event.stopPropagation(); openSnapshotPopup('${permId}')"
      title="View board snapshot when this was added"
      aria-label="Board snapshot">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 8h3l2-2h6l2 2h3v11H4z"></path>
      <circle cx="12" cy="13.5" r="3.5"></circle>
    </svg>
  </button>`;
}

/* Holds the current snapshot popup's data + which card is selected in the right pane. */
let _snapshotPopupState = null;

function openSnapshotPopup(permId) {
  const perm = Battlefield.getPermById(permId);
  if (!perm) return;
  const snap = perm._firedAtSnapshot;
  if (!snap) return;
  const kindLabel = perm.isSpell ? 'spell'
    : perm.isTriggeredAbility ? 'triggered ability'
    : perm.isActivatedAbility ? 'activated ability'
    : 'spell/ability';
  // Initial selection: the source permanent if it's in the snapshot, else the first one
  const snapPermIds = (snap.perms || []).filter(p => !p.isEmblem).map(p => p.id);
  const sourceId = perm.abilitySourceId || null;
  const initialSelected = (sourceId && snapPermIds.includes(sourceId)) ? sourceId : (snapPermIds[0] || null);
  _snapshotPopupState = { snap, selectedId: initialSelected, kindLabel };

  const overlay = _createModalOverlay('snapshot-modal-overlay', closeSnapshotPopup);
  overlay.innerHTML = _modalShell({
    title: `Board snapshot — ${escapeHtml(perm.name)}`,
    closeFn: 'closeSnapshotPopup',
    body: `
      <p class="snapshot-desc">
        This is the state of the board as of the resolution of this ${kindLabel}.
        This is what the ability checks to determine what it applies to.
      </p>
      <p class="snapshot-hint">Choose a card to see its final computed state at this moment.</p>
      <div class="snapshot-split">
        <div class="snapshot-board" id="snapshot-board-container"></div>
        <div class="snapshot-detail" id="snapshot-detail-container"></div>
      </div>
    `,
    footer: `<button class="btn" onclick="closeSnapshotPopup()">Close</button>`,
  });
  document.body.appendChild(overlay);
  renderSnapshotBoard(document.getElementById('snapshot-board-container'), snap);
  renderSnapshotDetail();
}

function closeSnapshotPopup() {
  const el = document.getElementById('snapshot-modal-overlay');
  if (el) el.remove();
  _snapshotPopupState = null;
}

/* Click handler for a card in the snapshot popup's left pane. */
function selectSnapshotCard(permId) {
  if (!_snapshotPopupState) return;
  _snapshotPopupState.selectedId = permId;
  const board = document.getElementById('snapshot-board-container');
  if (board) {
    board.querySelectorAll('.bf-card.bf-card-snapshot-selected').forEach(el => el.classList.remove('bf-card-snapshot-selected'));
    const sel = board.querySelector(`.bf-card[data-snap-id="${permId}"]`);
    if (sel) sel.classList.add('bf-card-snapshot-selected');
  }
  renderSnapshotDetail();
}

/* Right-pane final state of the selected snapshot card (ui-inspector's renderStateBlock). */
function renderSnapshotDetail() {
  const detail = document.getElementById('snapshot-detail-container');
  if (!detail || !_snapshotPopupState) return;
  const { snap, selectedId } = _snapshotPopupState;
  if (!selectedId) {
    detail.innerHTML = `<div class="snapshot-detail-empty">Select a card to see its final state.</div>`;
    return;
  }
  const states = snap.states instanceof Map ? snap.states : new Map(Object.entries(snap.states || {}));
  const perm = (snap.perms || []).find(p => p.id === selectedId);
  const state = states.get(selectedId);
  if (!perm || !state) {
    detail.innerHTML = `<div class="snapshot-detail-empty">No state data for this card.</div>`;
    return;
  }
  const isRulesMode = Battlefield.explanationMode === 'rules';
  const stateHtml = (typeof renderStateBlock === 'function')
    ? renderStateBlock(state, isRulesMode, state.name || perm.name)
    : `<pre>${escapeHtml(JSON.stringify(state, null, 2))}</pre>`;
  const picture = _snapCardHtml(perm, state, '');
  const ptHtml = (state.types || []).includes('Creature')
    ? `<div class="insp-final-pt">${escapeHtml(String(state.power))} / ${escapeHtml(String(state.toughness))}</div>`
    : '';
  detail.innerHTML = `
    <div class="snapshot-detail-header">
      <div class="snapshot-detail-title">
        <h3>${escapeHtml(state.name || perm.name)}</h3>
        <div class="snapshot-detail-sub">Final computed state at this moment</div>
      </div>
    </div>
    <div class="snapshot-detail-card">${picture}</div>
    <div class="snapshot-detail-body">
      ${stateHtml}
      ${ptHtml}
    </div>
  `;
  drawSymbols(detail);
  applyLiveBackgrounds();
}

/* What a picture taken before cards were noted in it (_textThen) would say of one, from its state then: a card with another name has another
   text, and of its own text what the state no longer has is gone, but for the lines that wait for a condition, a level or a chapter. */
function _shownFromState(p, fs, base, face) {
  const out = face ? { face } : {}, abilities = fs.abilities || [], printed = (base && base.printedAbilities) || abilities;
  const many = (kind, n) => (fs.subtypes || []).filter(t => TypeCatalog.officialList(kind).has(t)).length > n;
  if (many('creature', 100)) out.isAllCreatureTypes = true;
  if (many('land', 10)) out.isAllLandTypes = true;
  const mana = _typeLineMana(fs.subtypes || [], '').filter(a => abilities.includes(a));
  if (mana.length) out.landLines = mana;
  if (p.isFaceDown) { if (abilities.length) out.lines = [...abilities]; }
  else if (fs.name && fs.name !== p.name && !p.isRoom) out.own = [...abilities];
  else if (!p.isRoom && base) {
    const waits = base._sagaChapterThresholds || base._classLevelThresholds || base._spacecraftData, under = base._conditionalAbilityIndices;
    const kept = printed.filter((line, i) => abilities.includes(line) || waits || (under && under.has(i)));
    const lines = [...kept, ...abilities.filter(a => !printed.includes(a))];
    if (lines.length !== printed.length || lines.some((l, i) => l !== printed[i])) out.lines = lines;
  }
  return out;
}

/* A card of the snapshot as the live text needs it (renderLivePatches): what the picture noted of it, and for the rest the card as it is
   printed, which is the permanent still there or, if it has left or was turned over since, one made of its card. */
function _snapPermAndState(p, fs) {
  if (!fs || p.isManualEffect || p.isSpell || p.isEmblem) return null;
  const live = Battlefield.getPermById(p.id), card = p._card || (live && live.scryfallData);
  const face = p.shown ? p.shown.face || 0 : Math.max(0, ((card && card.card_faces) || []).findIndex(f => f.name === p.name));
  let base = live && live.name === p.name && (live.activeFaceIndex || 0) === face && !live.isFaceDown && !p.isFaceDown ? live : null;
  if (!base && card) base = createPermanent(card, p.timestamp, { faceIndex: face, isToken: !!p.isToken, suppressPrompt: true });
  const then = p.shown || _shownFromState(p, fs, base, face);
  if (!base) base = { scryfallData: {}, printedAbilities: !p.shown && then.own ? [] : then.own || then.lines || fs.abilities || [], printedColors: [] };
  const perm = Object.assign(Object.create(base), p);
  if (p.isRoom || then.room) perm._snapRoom = { faces: then.room || p.roomFaces, locked: p.roomLocked || (then.room || p.roomFaces).map(() => true) };
  // (Its lines under a condition are among those noted, whether or not it was met.)
  const own = then.own || base.printedAbilities;
  const state = { ...fs, ...then, abilities: then.lines || own, allPrintedAbilities: own, conditionalAbilityIndices: null };
  return { perm, state };
}

/* The card with its text as it was then. `inner`: what else is drawn on it. */
function _snapCardHtml(p, fs, inner, cls = '', attrs = '') {
  const then = _snapPermAndState(p, fs), live = then ? renderLivePatches(then.perm, then.state) : '';
  const src = p.imageUri && live.includes('data-src=') ? p.imageUri.replace('/small/', '/normal/') : _bfCardImage(p.imageUri);
  const turned = then && _liveFlipped(then.perm) ? ' bf-card-img-turned' : '';
  return `<div class="bf-card${cls}${_cardIsSideways(p) ? ' bf-card-sideways' : ''}"${attrs}>
      ${p.imageUri ? `<img src="${escapeAttr(src)}" alt="${escapeAttr(p.name)}" class="bf-card-img${turned}">` : `<div class="bf-card-no-img"><span>${escapeHtml(p.name)}</span></div>`}
      <div class="bf-card-overlay">${live}</div>
      ${inner}
    </div>`;
}

/* Read-only board renderer for a captured _firedAtSnapshot: like renderBattlefield but no handlers or SBA detection. */
function renderSnapshotBoard(container, snap) {
  if (!container) return;
  const { perms, states, mutateStacks, bestowTargets, players, activePlayerId } = snap;
  const finalStates = states instanceof Map ? states : new Map(Object.entries(states || {}));

  const battlefieldPerms = perms.filter(p => !p.isEmblem && !p.isTriggeredAbility && !p.isActivatedAbility);
  const permById = new Map(battlefieldPerms.map(p => [p.id, p]));

  // Group by controller (post-Layer-2, else owner)
  const groupsByController = new Map();
  for (const p of battlefieldPerms) {
    const ctrl = (finalStates.get(p.id)?.controller) || p.owner || (activePlayerId || 'player_0');
    if (!groupsByController.has(ctrl)) groupsByController.set(ctrl, []);
    groupsByController.get(ctrl).push(p);
  }

  // Active player first, then others, then any controller not in the players array
  const playerOrder = [];
  if (activePlayerId && groupsByController.has(activePlayerId)) playerOrder.push(activePlayerId);
  for (const pl of (players || [])) if (pl.id !== activePlayerId && groupsByController.has(pl.id)) playerOrder.push(pl.id);
  for (const ctrl of groupsByController.keys()) if (!playerOrder.includes(ctrl)) playerOrder.push(ctrl);

  if (battlefieldPerms.length === 0) {
    container.innerHTML = `<div class="snapshot-empty">No permanents were on the battlefield.</div>`;
    return;
  }

  // Attachers per target (snapshot perms carry no effects: inferred from perm.targetId + bestowTargets)
  const attachersByTarget = new Map();
  const attacherIds = new Set();
  for (const p of battlefieldPerms) {
    const fs = finalStates.get(p.id);
    const subs = fs ? (fs.subtypes || []) : (p.printedSubtypes || []);
    const isAura = subs.includes('Aura');
    const isEquipment = subs.includes('Equipment');
    if (!isAura && !isEquipment) continue;
    let targetId = (p.hasBestow && bestowTargets) ? bestowTargets[p.id] : null;
    if (!targetId) targetId = p.targetId || null;
    if (!targetId || !permById.has(targetId) || targetId === p.id) continue;
    if (!attachersByTarget.has(targetId)) attachersByTarget.set(targetId, []);
    attachersByTarget.get(targetId).push(p);
    attacherIds.add(p.id);
  }

  const stackTopById = new Map();
  const inAnyStack = new Set();
  for (const stack of (mutateStacks || [])) {
    if (stack.length >= 2) {
      stackTopById.set(stack[0], stack);
      for (const id of stack) inAnyStack.add(id);
    }
  }

  function renderSnapBadges(p) {
    const parts = [];
    if (p.isToken) parts.push('<div class="bf-card-token-badge">Token</div>');
    if (p.shown && p.shown.isCopy) parts.push('<div class="bf-card-copy-badge">Copy</div>');
    if (p.isSpell || (p.isManualEffect && !p.isTriggeredAbility && !p.isActivatedAbility))
      parts.push('<div class="bf-card-spell-badge">Spell</div>');
    if (p.isTriggeredAbility) parts.push('<div class="bf-card-spell-badge bf-card-trigger-badge">Trigger</div>');
    if (p.isActivatedAbility) parts.push('<div class="bf-card-spell-badge bf-card-activated-badge">Activated</div>');
    if (p._isCrewEffect) parts.push('<div class="bf-card-spell-badge bf-card-crew-badge">Crewed</div>');
    if (p._isSaddleEffect) parts.push('<div class="bf-card-spell-badge bf-card-saddle-badge">Saddled</div>');
    if (p.isFaceDown) {
      const m = p.faceDownMode === 'cloak' ? 'Cloaked' : p.faceDownMode === 'disguise' ? 'Disguised' : p.faceDownMode === 'manifest' ? 'Manifested' : p.faceDownMode === 'plain' ? 'Face down' : 'Morph';
      parts.push(`<div class="bf-card-facedown-badge">${m}</div>`);
    }
    return parts.join('');
  }

  function renderSnapCard(p) {
    const tapped = p.tapped ? ' bf-card-tapped' : '';
    const faceDown = p.isFaceDown ? ' bf-card-facedown' : '';
    const spellish = (p.isManualEffect || p.isSpell) ? ' bf-card-spell' : '';
    const selected = (_snapshotPopupState && _snapshotPopupState.selectedId === p.id) ? ' bf-card-snapshot-selected' : '';
    return _snapCardHtml(p, finalStates.get(p.id), `${p.label ? `<div class="bf-card-label" aria-hidden="true">${escapeHtml(p.label)}</div>` : ''}
      ${renderSnapBadges(p)}
      ${renderBfCounterBadges(p)}`, ` bf-card-snapshot${tapped}${faceDown}${spellish}${selected}`,
      ` data-snap-id="${escapeAttr(p.id)}" role="button" tabindex="0" aria-label="${escapeAttr(p.name)}" onclick="selectSnapshotCard('${escapeAttr(p.id)}')"`);
  }

  function renderSnapAttached(targetPerm, innerHtml) {
    const list = attachersByTarget.get(targetPerm.id) || [];
    if (!list.length) return innerHtml;
    const total = list.length;
    const fan = list.map((ap, i) =>
      `<div class="bf-attached" style="--i:${i}; --n:${total};">${renderSnapAttached(ap, renderSnapCard(ap))}</div>`
    ).join('');
    return `<div class="bf-attach-group"><div class="bf-attach-target">${innerHtml}</div><div class="bf-attached-fan">${fan}</div></div>`;
  }

  function renderPerm(p) {
    if (attacherIds.has(p.id)) return '';
    if (inAnyStack.has(p.id) && !stackTopById.has(p.id)) return '';
    if (stackTopById.has(p.id)) {
      const stack = stackTopById.get(p.id);
      const cards = stack.map(id => permById.get(id)).filter(Boolean);
      const top = cards[0];
      const topFs = finalStates.get(top.id);
      const mergedName = _stateName(topFs, top);
      const stackHtml = `<div class="bf-mutate-stack">
        <div class="bf-mutate-stack-label">Mutate: ${escapeHtml(mergedName)}</div>
        <div class="bf-mutate-stack-cards">
          ${cards.map((sp, idx) => {
            const isNonTop = idx !== 0;
            const stackLabel = idx === 0 ? '<div class="bf-mutate-pos-badge">TOP</div>'
              : (idx === cards.length - 1 ? '<div class="bf-mutate-pos-badge bf-mutate-pos-bottom">BTM</div>'
                 : '<div class="bf-mutate-pos-badge bf-mutate-pos-mid">MID</div>');
            const cardHtml = renderSnapCard(sp).replace('class="bf-card', `class="bf-card bf-card-in-stack${isNonTop ? ' bf-card-stack-non-top' : ''}`);
            return cardHtml + stackLabel;
          }).join('')}
        </div>
      </div>`;
      return renderSnapAttached(top, stackHtml);
    }
    return renderSnapAttached(p, renderSnapCard(p));
  }

  function playerLabel(ctrl) {
    const found = (players || []).find(pl => pl.id === ctrl);
    return found ? found.name : ctrl;
  }

  const sections = playerOrder.map(ctrl => {
    const ownPerms = (groupsByController.get(ctrl) || []).slice().sort((a, b) => a.timestamp - b.timestamp);
    const isActive = ctrl === activePlayerId;
    const cardsHtml = ownPerms.map(renderPerm).filter(Boolean).join('');
    if (!cardsHtml.trim()) return '';
    return `<div class="snapshot-player-section">
      <div class="snapshot-player-label${isActive ? ' snapshot-player-label-active' : ''}">${escapeHtml(playerLabel(ctrl))}${isActive ? ' (active player)' : ''}</div>
      <div class="snapshot-player-cards">${cardsHtml}</div>
    </div>`;
  }).join('');

  container.innerHTML = sections;
}

