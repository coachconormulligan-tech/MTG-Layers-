/* "The same is true for …" gives each variant of the abilities it lists (CR 702.1c): where a creature on the board, in a graveyard or exiled with the card
   has protection from black, hexproof from red and swampwalk, the card gives those of them its list names, and never "Hexproof", "Landwalk" or
   "Protection from any color". */
const _MANY = { layout: 'normal', name: 'Rival Many', type_line: 'Creature — Goblin', oracle_text: 'Protection from black\nHexproof from red\nSwampwalk', mana_cost: '{2}', cmc: 2, colors: ['R'], color_identity: ['R'], keywords: [], power: '2', toughness: '2' };
const _GIVES = { protection: 'Protection from black', hexproof: 'Hexproof from red', landwalk: 'Swampwalk' };
function probe(card, fi, out) {
  const text = oracleOf(card, fi).replace(/\([^)]*\)/g, ''), list = (/The same is true for ([^."]+)/i.exec(text) || [])[1];
  if (!list || /not on the battlefield|aren't on the battlefield|counter on it if a card discarded|from the draft/i.test(text)) return;
  const wants = Object.keys(_GIVES).filter(k => new RegExp('\\b' + k + '\\b', 'i').test(list));
  let many = [];
  SETUP = () => {
    many = [0, 1].map(k => { Battlefield.activePlayerId = PID(k); return Battlefield.addPermanent({ ..._MANY, name: 'Rival Many ' + k }, { suppressPrompt: true, controller: PID(k), owner: PID(k) }).id; });
    for (const pl of Battlefield.players) pl.graveyard = [JSON.parse(JSON.stringify(_MANY))];
    Battlefield.activePlayerId = 'player_0';
  };
  const given = () => { Battlefield._invalidate(); return [...Battlefield.getAllFinalStates()].filter(([id]) => !many.includes(id) && _isPermanent(Battlefield.getPermById(id)) && !(Battlefield.getPermById(id).printedAbilities || []).some(a => /^(hexproof|protection)/i.test(a))).map(([, s]) => _printedKeywords({ oracle_text: s.abilities.join('\n') })); };
  try {
    const fired = unitsOf(card, fi).filter(u => /The same is true for/i.test(u.text));
    for (const u of fired.length ? fired : [null]) {
      witnessBoard = true;
      const src = u ? fireUnit(card, fi, u, 'player_0').src : addAs(card, fi, false, 'player_0');
      if (/exiled|delve|craft/.test(text)) { Battlefield.addToExile(JSON.parse(JSON.stringify(_MANY)), { exiledWithId: src.id }); Battlefield.exile[Battlefield.exile.length - 1].counters = { blood: 1 }; }
      if (/^Equip/m.test(text)) Battlefield.applyEquipAttachment(src.id, Battlefield.extractActivatedAbilities(src.printedAbilities).find(a => a.isEquip).index, witnessIds[0]);
      const has = given().flat();
      for (const k of wants) if (!has.some(a => a.toLowerCase() === _GIVES[k].toLowerCase())) out({ w: 'not given', a: _GIVES[k], b: ' // ' + text.replace(/\n/g, ' / ').slice(0, 300) });
      for (const bad of ['Hexproof', 'Landwalk', 'Protection from any color', 'Protection']) if (has.includes(bad)) out({ w: 'given', a: bad });
    }
  } finally { SETUP = null; }
}
