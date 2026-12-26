/* What the probes of tests/pool.py share. They run inside tests/sweep.js, so its board of witnesses and its helpers are there too. */
let WHO = 'player_0', THIRD = false, SETUP = null;
const _origReset = resetBoard;
resetBoard = function () {
  _origReset();
  if (witnessBoard && THIRD) {
    const p3 = Battlefield.addPlayer('Third');
    Battlefield.activePlayerId = p3.id;
    for (const w of W_CARDS) {
      const p = Battlefield.addPermanent(witnessCard(w, p3.id), { suppressPrompt: true, controller: p3.id, owner: p3.id, isToken: /Token/.test(w[1]) });
      witnessIds.push(p.id);
    }
  }
  if (SETUP) SETUP();
  Battlefield.activePlayerId = WHO;
};
const PID = (i) => (Battlefield.players[i] || {}).id;
const otherOf = (w) => (Battlefield.players.find(p => p.id !== w) || {}).id;
function addAs(card, fi, isSpell, who) {
  WHO = who || 'player_0';
  // (the second player's id is made anew on every board, so it is read after the reset)
  let perm;
  if (WHO === 'p2') { const keep = resetBoard; const base = keep; resetBoard = function () { WHO = 'player_0'; base(); WHO = PID(1); Battlefield.activePlayerId = WHO; }; try { perm = addCard(card, fi, isSpell); } finally { resetBoard = keep; } }
  else perm = addCard(card, fi, isSpell);
  if (perm.needsChosenPlayer) Battlefield.setChosenPlayer(perm.id, otherOf(WHO));
  if (perm._isEnchantPlayer) Battlefield.setEnchantedPlayer(perm.id, perm._enchantOpponentOnly ? otherOf(WHO) : WHO);
  Battlefield.activePlayerId = WHO; Battlefield._invalidate();
  return perm;
}
const isSpellFace = (card, fi) => /\b(instant|sorcery)\b/i.test((_resolveCardFace(card, fi).type_line) || card.type_line || '');
const oracleOf = (card, fi) => { const f = _resolveCardFace(card, fi); return f.oracle_text || card.oracle_text || ''; };
/* sigs of the witnesses of one side, player names told from the source's side */
function sides(srcId, me) {
  Battlefield._invalidate();
  const st = Battlefield.getAllFinalStates(), names = Battlefield.players.map(p => p.name), mi = Battlefield.players.findIndex(p => p.id === me);
  const word = (i) => i === mi ? '<me>' : Battlefield.players.length === 2 ? '<opp>' : '<P' + i + '>';
  const say = (s) => { names.forEach((n, i) => { s = s.split(n).join(word(i)); }); Battlefield.players.forEach((p, i) => { s = s.split('Witness').join('W').split(p.id).join(word(i)); }); return s; };
  const o = {};
  for (const p of Battlefield.players) o[p.id] = [];
  witnessIds.forEach((id, k) => { const s = st.get(id), own = k < W_N ? PID(0) : k < 2 * W_N ? PID(1) : PID(2); o[own].push(s ? say(_stateSig(s) + '|' + s.controller) : 'none'); });
  const src = st.get(srcId);
  return { by: Battlefield.players.map(p => o[p.id]), src: src ? say(_stateSig(src) + '|' + src.controller) : 'none' };
}
const short = (sig) => { try { const i = sig.lastIndexOf('|'); const a = JSON.parse(sig.slice(0, i)); return `${a[5]}/${a[6]} ${a[0].join(' ')} ${a[2].slice(0, 5).join(' ')} ${a[3].join('')} [${a[4].map(x => String(x).slice(0, 60)).join('; ')}] {${(a[7] || []).join('; ').slice(0, 160)}} ${sig.slice(i + 1)}`; } catch (e) { return sig; } };
function firstDiff(a, b) { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `${W_CARDS[i % W_N][0]}: ${short(a[i])}  <>  ${short(b[i])}`; return null; }
/* every spell mode-less text, trigger and activated ability of a face, fired as the site does; returns the pseudo-permanent */
function unitsOf(card, fi) {
  if (isSpellFace(card, fi)) return [{ kind: 'spell', text: oracleOf(card, fi) }];
  const p = addAs(card, fi, false, 'player_0'), st = Battlefield.getAllFinalStates().get(p.id), out = [];
  const ab = (st && st.abilities) || [];
  for (const a of Battlefield.triggersOf(p.id, ab)) (a.options && a.options.length ? a.options : [a.effectText]).forEach((t, o) => out.push({ kind: 'trigger', index: a.index, o, text: t, opt: !!(a.options && a.options.length) }));
  for (const a of Battlefield.extractActivatedAbilities(ab).filter(a => !(a.isCrew || a.isSaddle || a.isEquip || a.isReconfigure || a.isFortify || a.isMonstrosity))) (a.options && a.options.length ? a.options : [a.effectText]).forEach((t, o) => out.push({ kind: 'activated', index: a.index, o, text: t, opt: !!(a.options && a.options.length) }));
  return out;
}
function fireUnit(card, fi, u, who, after) {
  const src = addAs(card, fi, u.kind === 'spell', who); if (after) after(src);
  if (u.kind === 'spell') return { src, row: src };
  const states = Battlefield.getAllFinalStates(), ab = (states.get(src.id) || {}).abilities || [];
  const list = u.kind === 'trigger' ? Battlefield.triggersOf(src.id, ab) : Battlefield.extractActivatedAbilities(ab);
  const a = list.find(x => x.index === u.index); if (!a) return { src, row: null };
  let t = u.opt ? a.options[u.o] : a.effectText;
  t = t.replace(/the\s+color\s+of\s+your\s+choice/i, 'red'); if (_SPELL_COLORS_RE.test(t)) t = _writeSpellColors(t, ['red']);
  const row = u.kind === 'trigger' ? Battlefield.addTriggeredAbility(src.id, a.index, t, a.fullText, states) : Battlefield.addActivatedAbility(src.id, a.index, t, a.fullText, states);
  if (!row) return { src, row: null };
  if (u.kind === 'trigger') { Battlefield.injectTriggeredExchange(row, src.id, t); Battlefield.injectTriggeredBecomesLand(row, src.id, t); }
  if (row.hasXValue) Battlefield.setXValue(row.id, X_VALUE);
  if (row.needsChosenColor) Battlefield.setChosenColor(row.id, 'red');
  if (row.needsChosenCardType) Battlefield.setChosenCardType(row.id, 'artifact');
  if (row.needsChosenCreatureType) Battlefield.setChosenCreatureType(row.id, 'Goblin');
  if (row.needsChosenLandType) Battlefield.setChosenLandType(row.id, 'Forest');
  if (row.needsChosenParity) Battlefield.setChosenParity(row.id, 'even');
  Battlefield._invalidate();
  return { src, row };
}
/* the witness index a permanent is, told from me: [side, k] with side 0 = mine */
function whoIs(id, me, src) { if (id === src) return 'src'; const i = witnessIds.indexOf(id); if (i < 0) return 'other'; const own = Math.floor(i / W_N), mi = Battlefield.players.findIndex(p => p.id === me); return (own === mi ? 'mine' : Battlefield.players.length === 2 ? 'theirs' : 'P' + own) + ' ' + W_CARDS[i % W_N][0]; }
function listsOf(row, me, src) {
  const k = getTargetPickerKind(row.id, Battlefield.getAllFinalStates().get(row.id)), o = { kind: k.kind, lists: [] };
  const n = Array.isArray(k.slots) ? k.slots.length : k.slots;
  const L = (q) => (getTargetCandidates(row.id, q).candidates || []).map(c => c.id);
  if (k.kind === 'slotted') for (let s = 0; s < n; s++) o.lists.push({ q: { kind: 'slotted', slot: s }, ids: L({ kind: 'slotted', slot: s }) });
  else if (k.kind === 'multi') o.lists.push({ q: { kind: 'multi', slotIndex: 0 }, ids: L({ kind: 'multi', slotIndex: 0 }) });
  else if (k.kind === 'single') o.lists.push({ q: { kind: 'single' }, ids: L({ kind: 'single' }) });
  o.names = o.lists.map(l => l.ids.map(id => whoIs(id, me, src)).sort());
  return o;
}
function setPick(row, q, id) { if (q.kind === 'slotted') Battlefield.setSlottedTarget(row.id, q.slot, id); else if (q.kind === 'multi') Battlefield.setMultiTarget(row.id, q.slotIndex, id); else Battlefield.setTarget(row.id, id); Battlefield._invalidate(); }
function pickPlayers(row, me, idx) { const opp = PID(idx) !== me && PID(idx) ? PID(idx) : otherOf(me); if (row._targetsOpponentPlayer) Battlefield.setTargetOpponent(row.id, opp); if (row._targetsChosenPlayer) Battlefield.setTargetPlayer(row.id, opp); if (row.needsChosenPlayer) Battlefield.setChosenPlayer(row.id, opp); Battlefield._invalidate(); }
function yes(row) { for (let i = 1; i <= 6; i++) if (row['additionalCostLabel' + (i > 1 ? i : '')]) Battlefield.setAdditionalCostPaid(row.id, true, i); Battlefield._invalidate(); }
/* boards that meet many conditions: call after the card is there */
const gyCard = (n, t, extra) => ({ name: n, type_line: t, layout: 'normal', oracle_text: '', mana_cost: '{2}', cmc: 2, colors: ['B'], color_identity: ['B'], keywords: [], ...(/Creature/.test(t) ? { power: '2', toughness: '2' } : {}), ...extra });
const FULLGY = () => [['a', 'Creature — Elf'], ['b', 'Instant — Lesson'], ['c', 'Sorcery'], ['d', 'Land'], ['e', 'Artifact Creature — Assassin'], ['f', 'Enchantment'], ['g', 'Planeswalker — Jace'], ['h', 'Creature — Zombie'], ['i', 'Instant']].map(([n, t], k) => gyCard('Gy ' + n, t, { cmc: k + 1 }));
function boardOf(kind, id, me) {
  const mi = Battlefield.players.findIndex(p => p.id === me), my = Battlefield.players[mi], op = Battlefield.players[mi ? 0 : 1], p = id && Battlefield.getPermById(id);
  if (kind === 'rich') {
    Battlefield.setTurnPlayer(me); my.graveyard = FULLGY(); op.graveyard = FULLGY();
    Object.assign(my.gameState, { currentLife: 45, handSize: 8, hasCityBlessing: true, hasEnduringStory: true, hasMaxSpeed: true, hasCompletedDungeon: true, isMonarch: true, hasInitiative: true, experienceCounters: 3 }); Object.assign(op.gameState, { currentLife: 5, handSize: 0, poisonCounters: 4 });
    if (p && !p.isSpell) { Battlefield.addCounter(id, '+1/+1', 3); const st = Battlefield.getAllFinalStates().get(id); if (st && (st.types || []).includes('Creature')) Battlefield.toggleAttacking(id); }
  } else if (kind === 'poor') {
    Battlefield.setTurnPlayer(op.id); Object.assign(my.gameState, { currentLife: 4, handSize: 0 }); Object.assign(op.gameState, { currentLife: 40, handSize: 8, isMonarch: true });
    if (p && !p.isSpell && !p.tapped) Battlefield.toggleTapped(id);
  }
  Battlefield._invalidate();
}
