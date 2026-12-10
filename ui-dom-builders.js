/* ui-dom-builders.js — shared builders for option lists and other repeated DOM fragments. */

/* <option> elements for a set of players, with one optional pre-selected id (the "target opponent / target
   player / enchanted player" dropdowns in ui-targeting.js). */
function buildPlayerSelectOptions(players, currentId) {
  return (players || []).map(pl =>
    `<option value="${escapeAttr(pl.id)}" ${pl.id === currentId ? 'selected' : ''}>${escapeHtml(pl.name)}</option>`
  ).join('');
}
