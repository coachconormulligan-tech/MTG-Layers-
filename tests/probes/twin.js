/* One creature printed two ways: its keywords on a line each, and in a comma list. Every card must do the same to both, for each player and in each
   of three sets of keywords, and list both or neither as a target. */
const TWIN_SETS = [
  ['Flying', 'First strike', 'Vigilance', 'Trample', 'Haste', 'Lifelink', 'Deathtouch', 'Menace', 'Reach'],
  ['Defender', 'Indestructible', 'Infect', 'Double strike', 'Flash', 'Islandwalk', 'Hexproof'],
  ['Ward {2}', 'Prowess', 'Toxic 1', 'Shroud', 'Protection from red', 'Exalted', 'Fear', 'Wither', 'Soulbond', 'Changeling', 'Annihilator 1', 'Banding'],
];
const TWIN_WORDS = /\b(flying|first strike|double strike|vigilance|trample|haste|lifelink|deathtouch|menace|reach|defender|indestructible|infect|flash|\w+walk|hexproof|ward|prowess|toxic|shroud|protection|exalted|fear|wither|soulbond|changeling|annihilator|banding|keyword|ability|abilities)\b/i;
const _twinKeyword = (a) => TWIN_SETS.flat().some(k => a.toLowerCase().startsWith(k.toLowerCase() + ', '));
const _twinSet = (l) => [...new Set(l.map(x => x.toLowerCase()))].sort();
function _twin(set, inOneLine, owner) {
  const kws = TWIN_SETS[set], me = Battlefield.activePlayerId;
  const card = { name: 'Twin' + set + (inOneLine ? 'C' : 'L') + owner, type_line: 'Creature — Goblin Soldier', power: '2', toughness: '2', colors: ['R'], mana_cost: '{1}{R}', cmc: 2, layout: 'normal',
    oracle_text: inOneLine ? kws.map((x, i) => i ? x.toLowerCase() : x).join(', ') : kws.join('\n') };
  Battlefield.activePlayerId = PID(owner);
  const p = Battlefield.addPermanent(card, { suppressPrompt: true, controller: PID(owner), owner: PID(owner) });
  Battlefield.activePlayerId = me;
  return p.id;
}
/* What a card made of one twin, by part, told so that both read alike. */
const _twinFacts = (s) => ({
  'power/toughness': [s.power + '/' + s.toughness], types: _twinSet([...s.types]), subtypes: _twinSet(s.isAllCreatureTypes ? ['every creature type'] : [...s.subtypes]), colors: [...s.colors],
  abilities: _twinSet(s.abilities.flatMap(a => _twinKeyword(a) ? a.split(/, /) : [a])), traits: (s.traits || []).map(t => t.replace(/Twin\w+/g, 'it')),
});
function probe(card, fi, out) {
  if (!TWIN_WORDS.test(oracleOf(card, fi))) return;
  const isSpell = isSpellFace(card, fi), seen = new Set();
  const compare = (pairs, unit, rowId) => {
    const states = Battlefield.getAllFinalStates();
    let list = null;
    if (rowId) { const k = getTargetPickerKind(rowId, states.get(rowId)); if (k.kind === 'single' || k.kind === 'multi') list = new Set((getTargetCandidates(rowId, { kind: k.kind }).candidates || []).map(c => c.id)); }
    for (const [a, b] of pairs) {
      if (!states.get(a) || !states.get(b)) continue;
      const x = _twinFacts(states.get(a)), y = _twinFacts(states.get(b));
      for (const k of Object.keys(x)) {
        const only = (p, q) => p.filter(v => !q.includes(v)).join('; ');
        if (JSON.stringify(x[k]) === JSON.stringify(y[k]) || seen.has(unit + k)) continue;
        seen.add(unit + k); out({ w: unit + ', ' + k, a: 'a line each: ' + only(x[k], y[k]), b: 'in one line: ' + only(y[k], x[k]) });
      }
      if (list && list.has(a) !== list.has(b) && !seen.has(unit + 'list')) { seen.add(unit + 'list'); out({ w: unit + ', target list', a: 'lists the one with its keywords ' + (list.has(a) ? 'a line each' : 'in one line') + ' only' }); }
    }
  };
  // (Both twins stand on the board before the card is added, on a board of their own for each unit.)
  const onBoard = (f) => {
    const reset = resetBoard;
    witnessBoard = true; resetBoard();
    const pairs = [];
    for (let set = 0; set < TWIN_SETS.length; set++) for (const o of [0, 1]) pairs.push([_twin(set, false, o), _twin(set, true, o)]);
    Battlefield.activePlayerId = PID(0); Battlefield._invalidate();
    resetBoard = () => {};
    try { f(pairs); } finally { resetBoard = reset; }
  };
  onBoard(pairs => { const p = addAs(card, fi, isSpell, 'player_0'); compare(pairs, isSpell ? 'the spell' : 'the card', p && p.id); });
  if (isSpell) return;
  for (const u of unitsOf(card, fi)) onBoard(pairs => { const f = fireUnit(card, fi, u, 'player_0'); if (f && f.row) compare(pairs, u.kind + ' ' + (u.index + 1), f.row.id); });
}
