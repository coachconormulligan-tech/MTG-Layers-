/* ui-modal-printing.js: "Change version" in a card's menu: which printing of the card is shown (Conor, 2026-12-30). Only the
   picture changes: Battlefield.setPrinting (cards-share.js). The printings come from Scryfall (printingsOf, cards-scryfall.js). */

/* [KEY: MODAL-PRINTING] */
let _printPick = null;      // { permId, prints, next, state: 'loading' | 'failed' | '' }

function openPrintingModal(permId) {
  const p = Battlefield.getPermById(permId);
  if (!p || !p.scryfallData) return;
  closePrintingModal();
  _printPick = { permId, prints: [], next: null, state: '' };
  document.body.appendChild(_createModalOverlay('printing-modal-overlay', closePrintingModal));
  _printLoad();
}

function closePrintingModal() {
  document.getElementById('printing-modal-overlay')?.remove();
  _printPick = null;
}

async function _printLoad() {
  const pick = _printPick, p = Battlefield.getPermById(pick.permId);
  pick.state = 'loading';
  _printRender();
  try {
    const { prints, next } = await printingsOf(p.scryfallData, pick.next);
    pick.prints.push(...prints);
    Object.assign(pick, { next, state: '' });
  } catch (e) { pick.state = 'failed'; }
  if (pick === _printPick) _printRender();
}

function _printChoose(i) {
  const { permId, prints } = _printPick;
  closePrintingModal();
  Battlefield.setPrinting(permId, prints[i]);
  renderAll();
}

function _printRender() {
  const { permId, prints, next, state } = _printPick, p = Battlefield.getPermById(permId);
  if (!p) { closePrintingModal(); return; }
  const at = p.activeFaceIndex || 0;
  const cards = prints.map((c, i) => {
    const img = (((c.card_faces || [])[at] || {}).image_uris || c.image_uris || c.card_faces[0].image_uris).small, on = c.id === p.scryfallData.id;
    const words = `${escapeHtml(c.set_name || '')} <span class="dim">${escapeHtml(c.collector_number || '')}${c.released_at ? ', ' + c.released_at.slice(0, 4) : ''}</span>`;
    return `<button class="print-pick${on ? ' active' : ''}" aria-pressed="${on}" onclick="_printChoose(${i})"><img src="${escapeAttr(img)}" alt="" loading="lazy">${words}</button>`;
  }).join('');
  const foot = state === 'loading' ? '<p class="dim">Loading versions.</p>'
    : state === 'failed' ? '<p class="dim">The versions could not be loaded.</p><button class="btn btn-sm" onclick="_printLoad()">Try again</button>'
    : next ? '<button class="btn btn-sm" onclick="_printLoad()">Show more</button>' : prints.length ? '' : '<p class="dim">No other version was found.</p>';
  drawInto(document.getElementById('printing-modal-overlay'), _modalShell({ title: 'Version of ' + escapeHtml(p.name), closeFn: 'closePrintingModal',
    body: `<div class="print-list">${cards}</div>${foot}` }));
}
/* [END: MODAL-PRINTING] */
