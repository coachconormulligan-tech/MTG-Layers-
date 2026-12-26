/* Every kind of counter a card names, put on a creature, does what CR 122.1 says: +X/+Y changes power and toughness (122.1a), one named after a keyword of
   122.1b gives that keyword, a hone counter on an Equipment gives equipped creature +1/+0 (122.1j), and any other gives nothing. */
const _KEYWORDS_OF_122 = ['flying', 'first strike', 'double strike', 'deathtouch', 'decayed', 'exalted', 'haste', 'hexproof', 'indestructible', 'lifelink', 'menace', 'reach', 'shadow', 'trample', 'vigilance'];
const _BODY = { layout: 'normal', name: 'Rival Body', type_line: 'Creature — Goblin', oracle_text: '', mana_cost: '{2}', cmc: 2, colors: ['R'], color_identity: ['R'], keywords: [], power: '6', toughness: '6' };
const _TOOL = { layout: 'normal', name: 'Rival Tool', type_line: 'Artifact — Equipment', oracle_text: 'Equip {1}', mana_cost: '{2}', cmc: 2, colors: [], color_identity: [], keywords: [] };
const _seenKinds = new Set();
function probe(card, fi, out) {
  const text = oracleOf(card, fi).replace(/\([^)]*\)/g, '');
  const NOT_A_KIND = /^(?:a|an|of|those|each|all|with|its|had|have|has|no|more|another|two|three|five|six|twenty|may|then|instead|additional|and|that|would|x|as|\d+|different|many|token|don't|named|get|his|moved|keyword|creature's|control|one|everything)$/i;
  for (const m of text.matchAll(/((?:first |double )?[+\-\w'/’]+) counters?\b/gi)) {
    const kind = m[1].toLowerCase(); if (NOT_A_KIND.test(kind) || _seenKinds.has(kind)) continue; _seenKinds.add(kind);
    const add = (c) => Battlefield.addPermanent({ ...c }, { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
    Battlefield.clear(); const b = add(_BODY), t = add(_TOOL);
    Battlefield.applyEquipAttachment(t.id, 0, b.id); Battlefield.addCounter(b.id, kind, 2); Battlefield.addCounter(t.id, kind, 2); Battlefield._invalidate();
    const s = Battlefield.getAllFinalStates().get(b.id), pt = /^([+-]\d+)\/([+-]\d+)$/.exec(kind);
    const want = pt ? [6 + 2 * +pt[1], 6 + 2 * +pt[2], ''] : kind === 'hone' ? [8, 6, ''] : [6, 6, _KEYWORDS_OF_122.includes(kind) ? (kind === 'exalted' ? 'exalted,exalted' : kind) : ''];
    const got = [s.power, s.toughness, s.abilities.join(',').toLowerCase()];
    if (got.join('|') !== want.join('|')) out({ w: kind, a: 'got ' + got.join(' '), b: ' should be ' + want.join(' ') });
  }
}
