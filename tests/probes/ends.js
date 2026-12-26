/* One effect ends while another holds.
   "ended"   An Aura that enchants a creature, on a land that is one only as long as something else says so, which then leaves. An Aura whose own words
             make it a creature ("Enchanted creature … is a green Elk creature") stays, and the land is what it was a moment before, also on a
             saved board (rulings on Kenrith's Transformation, Darksteel Mutation); any other falls off (CR 704.5m).
   "no type" Whatever the card does, nothing has a creature type and is no creature or kindred (CR 205.3d): beside it stand permanents of the
             other types and one that is a creature only in its card's own opinion (a God with too little devotion). */
const _END = (n, t, x) => Object.assign({ layout: 'normal', name: n, type_line: t, oracle_text: '', mana_cost: '{2}', cmc: 2, colors: [], color_identity: [], keywords: [] }, x);
const _put = (c) => { Battlefield.activePlayerId = PID(0); return Battlefield.addPermanent(c, { suppressPrompt: true, controller: PID(0), owner: PID(0) }); };
const _look = (id) => { Battlefield._invalidate(); const s = Battlefield.getAllFinalStates().get(id); return s ? JSON.stringify([s.types.slice().sort(), s.subtypes.slice().sort(), s.colors, s.power, s.toughness, s.abilities]) : null; };
const _fell = (id) => Battlefield.judgeStateBased().fallsOff.some(f => f.id === id);
const _CREATURELY = ['Creature', 'Kindred', 'Tribal'];
function _misfits() {
  Battlefield._invalidate();
  const o = new Set();
  for (const [id, s] of Battlefield.getAllFinalStates()) {
    const p = Battlefield.getPermById(id);
    if (!p || !_isPermanent(p) || !(s.types || []).length || _CREATURELY.some(t => s.types.includes(t))) continue;
    const odd = (s.subtypes || []).filter(x => TypeCatalog.isCreatureType(x));
    if (odd.length) o.add(`${p.name} is "${s.types.join(' ')} \u2014 ${odd.slice(0, 3).join(' ')}"`);
  }
  return [...o].join('; ');
}
function _auraEnds(card, fi, out) {
  const text = oracleOf(card, fi), aura = /^Enchant creature\b(?!,| or| you don't| an opponent)[^\n]*/m.test(text), bestow = /^Bestow\b/m.test(text);
  if (!aura && !bestow) return;
  const own = /\benchanted creature\b[^."]*\b(?:is|becomes) an? [^.",]*\bcreature\b(?! (?:cards?|types?|spells?)\b)/i.exec(text.replace(/\([^)]*\)/g, '').split('\n').filter(l => !/^(?:When|Whenever|At|As long as)\b/.test(l) && !/^[^"]*:/.test(l)).join('\n'));
  const makes = !!own && !/\bcopy of\b/i.test(own[0]);
  witnessBoard = false; resetBoard();
  const land = _put(_END('Rival Glade', 'Land', { oracle_text: '{T}: Add {C}.', mana_cost: '', cmc: 0 }));
  const wakes = _put(_END('Rival Waking', 'Enchantment', { oracle_text: 'All lands are 2/2 white Elf creatures that are still lands.' }));
  const reset = resetBoard; resetBoard = () => {};   // (addAs would clear the board)
  let a; try { a = addAs(card, fi, false, 'player_0'); } finally { resetBoard = reset; }
  if (bestow) Battlefield.applyBestow(a.id, land.id); else Battlefield.setTarget(a.id, land.id);
  Battlefield._invalidate();
  if (Battlefield.attachedToOf(a.id) !== land.id || _fell(a.id)) return;
  const before = _look(land.id);
  Battlefield.removePermanent(wakes.id);
  const after = _look(land.id), fell = _fell(a.id);
  if (!makes) { if (!fell) out({ w: 'ended', a: 'stays on a permanent that is no creature: ' + after }); return; }
  if (fell) out({ w: 'ended', a: 'falls off, though it makes what it enchants a creature' });
  else if (JSON.parse(after)[0].includes('Creature') !== true || JSON.parse(after)[3] !== JSON.parse(before)[3]) out({ w: 'ended', a: before + ' <> ' + after });
  const at = Battlefield.permanents.findIndex(p => p.id === land.id), data = JSON.parse(JSON.stringify(Battlefield.serialize()));
  Battlefield.restore(data);
  const again = _look(Battlefield.permanents[at].id);
  if (again !== after) out({ w: 'ended, saved', a: after + ' <> ' + again });
}
function probe(card, fi, out) {
  _auraEnds(card, fi, out);
  const isSpell = isSpellFace(card, fi), said = oracleOf(card, fi);
  if (!/\bcreature types?\b/i.test(said) && !(said.match(/[A-Z][\w'-]+/g) || []).some(w => TypeCatalog.isCreatureType(w) || TypeCatalog.isCreatureType(singularizeCreatureType(w)))) return;
  let god = null;
  const extras = () => ['Creature \u2014 Bear', 'Artifact Creature \u2014 Golem', 'Artifact', 'Artifact \u2014 Vehicle', 'Basic Land \u2014 Forest', 'Enchantment \u2014 Shrine', 'Planeswalker \u2014 Jace'].map((t, i) => _put(_END('Rival ' + i, t, /Vehicle|Creature/.test(t) ? { power: '3', toughness: '3' } : { loyalty: '3' })))
    .concat(_put(_END('Rival God', 'Legendary Enchantment Creature \u2014 God', { power: '6', toughness: '6', oracle_text: 'As long as you control an Aura, Rival God isn\'t a creature.' })));
  // (The God falls asleep once the card has done what it does: an Aura comes.)
  const check = (row, what) => {
    pickPlayers(row, 'player_0', 0); yes(row);
    const st = Battlefield.getAllFinalStates().get(row.id), k = getTargetPickerKind(row.id, st);
    const q = k.kind === 'slotted' ? { kind: 'slotted', slot: 0 } : k.kind === 'multi' ? { kind: 'multi', slotIndex: 0 } : k.kind === 'single' ? { kind: 'single' } : null;
    if (q && (getTargetCandidates(row.id, q).candidates || []).some(c => c.id === god)) setPick(row, q, god);
    _put(_END('Rival Sash', 'Enchantment \u2014 Aura', { oracle_text: 'Enchant player' }));
    const m = _misfits(); if (m) out({ w: 'no type, ' + what, a: m });
  };
  const reset = resetBoard;
  for (const u of isSpell ? [null] : [null, ...unitsOf(card, fi)]) {
    witnessBoard = false; resetBoard(); extras();
    god = Battlefield.permanents.find(p => p.name === 'Rival God').id;
    resetBoard = () => {};   // (addAs and fireUnit would clear the board)
    let row; try { row = u ? (fireUnit(card, fi, u, 'player_0') || {}).row : addAs(card, fi, isSpell, 'player_0'); } finally { resetBoard = reset; }
    if (row) check(row, u ? u.kind + ' ' + (u.index + 1) : isSpell ? 'the spell' : 'the card');
  }
}
