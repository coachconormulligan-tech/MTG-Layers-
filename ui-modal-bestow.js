/* ui-modal-bestow.js — Bestow target selection modal (CR 702.103).
   Extracted from ui-modals.js. */

/* [KEY: MODAL-BESTOW]  —  Bestow target selection modal */
function openBestowModal(permId) {
  const perm = Battlefield.getPermById(permId);
  if (!perm) return;

  const finalStates = Battlefield.getAllFinalStates();
  const currentTargetId = Battlefield.getBestowTarget(permId) || '';
  const validTargets = getBestowCandidates(permId).map(c => c.perm);

  const overlay = _createModalOverlay('bestow-modal-overlay', closeBestowModal);


  const targetsHtml = validTargets.length === 0
    ? '<div class="dim" style="padding:8px 0">No creatures on the battlefield to enchant.</div>'
    : `<div class="modal-perm-list">${validTargets.map(t => _renderPermItem(t, finalStates, {
      onClick: `applyBestowModal('${permId}', '${t.id}')`,
      selectedId: currentTargetId,
      selectedClass: 'bestow-target-selected',
    })).join('')}</div>`;

  overlay.innerHTML = _modalShell({
    title: `Bestow - ${escapeHtml(perm.name)}`,
    closeFn: 'closeBestowModal',
    body: `
      <p class="dim" style="margin-bottom:10px;font-size:0.85em">
      CR 702.103b: While enchanting a creature via bestow, this card is an Aura enchantment, not a creature.
      If the enchanted creature leaves the battlefield, this card becomes a creature again.
      </p>
      <div class="modal-section-title">Choose a creature</div>
      ${targetsHtml}`,
    footer: `
      <button class="btn btn-sm" onclick="closeBestowModal()">Cancel</button>`,
  });

  document.body.appendChild(overlay);
}

/* A press on a creature of the list bestows it there. */
function applyBestowModal(bestowPermId, targetId) {
  Battlefield.applyBestow(bestowPermId, targetId);
  closeBestowModal();
  _evalAndRender();
  if (Battlefield.inspectedId) selectPermanent(Battlefield.inspectedId);
}

function closeBestowModal() {
  const overlay = document.getElementById('bestow-modal-overlay');
  if (overlay) overlay.remove();
}

function removeBestow(permId) {
  Battlefield.removeBestow(permId);
  _evalAndRender();
}
/* [END: MODAL-BESTOW] */

