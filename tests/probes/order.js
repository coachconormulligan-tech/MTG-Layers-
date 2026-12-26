/* The order in which targets are picked decides nothing: a spell's or ability's effect has the timestamp of its row (CR 613.7b), an Aura's that of
   the Aura as it entered. The card, or what it fires, stands beside a spell and an Aura that both take abilities, color, type and P/T, before them
   and after them in the list; all go on the same creature, picked in the order of the rows and in the opposite one. */
const RIVALS = [
  { name: 'Rival Frog', type_line: 'Instant', oracle_text: 'Until end of turn, target creature loses all abilities and becomes a blue Frog with base power and toughness 1/1.' },
  { name: 'Rival Ape', type_line: 'Enchantment — Aura', oracle_text: 'Enchant creature\nEnchanted creature loses all abilities and is a red Ape creature with base power and toughness 7/7.' },
];
function _rival(k) {
  const c = Object.assign({ layout: 'normal', mana_cost: '{1}{U}', cmc: 2, colors: ['U'], color_identity: ['U'], keywords: [] }, RIVALS[k]);
  Battlefield.activePlayerId = PID(0);
  return k ? Battlefield.addPermanent(c, { suppressPrompt: true, controller: PID(0), owner: PID(0) }) : Battlefield.addSpell(c, { suppressPrompt: true, controller: PID(0), owner: PID(0) });
}
/* The first list a row offers, as { q, ids }. */
function _firstList(id) {
  const st = Battlefield.getAllFinalStates().get(id), k = getTargetPickerKind(id, st);
  if (!['single', 'multi', 'slotted'].includes(k.kind)) return null;
  const q = k.kind === 'slotted' ? { kind: 'slotted', slot: 0 } : k.kind === 'multi' ? { kind: 'multi', slotIndex: 0 } : { kind: 'single' };
  return { q, ids: (getTargetCandidates(id, q).candidates || []).map(c => c.id) };
}
function probe(card, fi, out) {
  const isSpell = isSpellFace(card, fi);
  if (!/target|Enchant /.test(oracleOf(card, fi))) return;
  const run = (u, rivalFirst, reverse) => {
    const reset = resetBoard;
    witnessBoard = true; resetBoard(); Battlefield._invalidate();
    // (The card itself stands there first: it is fired later, or, a spell or an Aura, is the row itself.)
    let src = null;
    if (u.kind === 'trigger' || u.kind === 'activated') { resetBoard = () => {}; src = addAs(card, fi, false, 'player_0'); resetBoard = reset; }
    const rows = [];
    const mine = () => {
      if (!src) { resetBoard = () => {}; const p = addAs(card, fi, isSpell, 'player_0'); resetBoard = reset; return p; }
      const states = Battlefield.getAllFinalStates(), ab = (states.get(src.id) || {}).abilities || [];
      const a = (u.kind === 'trigger' ? Battlefield.triggersOf(src.id, ab) : Battlefield.extractActivatedAbilities(ab)).find(x => x.index === u.index);
      if (!a) return null;
      const t = u.opt ? a.options[u.o] : a.effectText;
      const p = u.kind === 'trigger' ? Battlefield.addTriggeredAbility(src.id, a.index, t, a.fullText, states) : Battlefield.addActivatedAbility(src.id, a.index, t, a.fullText, states);
      if (p && p.hasXValue) Battlefield.setXValue(p.id, X_VALUE);
      return p;
    };
    if (rivalFirst) { rows.push(_rival(0), _rival(1)); rows.push(mine()); } else { rows.push(mine()); rows.push(_rival(0), _rival(1)); }
    if (rows.some(r => !r)) return null;
    const lists = rows.map(r => _firstList(r.id));
    if (lists.some(l => !l)) return null;
    // (Not what a pick keeps out of the others' lists: one all three offer.)
    const at = witnessIds.findIndex(id => lists.every(l => l.ids.includes(id)));
    if (at < 0) return null;
    const order = [0, 1, 2]; if (reverse) order.reverse();
    for (const i of order) setPick(rows[i], lists[i].q, witnessIds[at]);
    // (An Aura refused as its creature is a land by then: another board, not another order.)
    if (rows.some(r => !Battlefield.effects.some(e => e.sourceId === r.id && (e.targetId === witnessIds[at] || (e.targetIds || []).includes(witnessIds[at]))))) return null;
    const me = sides(src ? src.id : rows[0].id, 'player_0'), st = Battlefield.getAllFinalStates();
    return { at, by: me.by, list: Battlefield.permanents.slice().sort((a, b) => a.timestamp - b.timestamp).map(p => p.name).join(', ') };
  };
  const units = isSpell ? [{ kind: 'spell' }] : [...(/^Enchant /m.test(oracleOf(card, fi)) ? [{ kind: 'aura' }] : []), ...unitsOf(card, fi).filter(u => /\btarget\b/.test(u.text || ''))];
  for (const u of units) for (const rivalFirst of [false, true]) {
    const a = run(u, rivalFirst, false), b = a && run(u, rivalFirst, true);
    if (!a || !b) continue;
    const d = a.by.map((x, i) => firstDiff(x, b.by[i])).find(Boolean);
    const what = u.kind + (u.index != null ? ' ' + (u.index + 1) : '') + (rivalFirst ? ', after the others' : ', before the others');
    if (d) out({ w: what, a: 'picked in the order of the rows <> in the opposite order: ' + d });
    else if (a.list !== b.list) out({ w: what, a: 'the rows moved: ' + a.list.slice(-160) + ' <> ' + b.list.slice(-160) });
  }
}
