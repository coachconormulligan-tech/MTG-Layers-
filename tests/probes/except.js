/* "… as a copy of any creature, except it's 7/7" (CR 707.9d): the copy does not take the ability that defines what the exception says. Each such card copies
   a creature that counts its power, one with devoid and one that is all colors; what it must be is read from the words after "except". */
const _DEFINED = [
  ['counts', { power: '*', toughness: '*', colors: ['G'], oracle_text: "This creature's power and toughness are each equal to the number of creatures on the battlefield." }],
  ['devoid', { power: '2', toughness: '2', colors: [], oracle_text: 'Devoid (This card has no color.)\nFlying' }],
  ['all colors', { power: '2', toughness: '2', colors: ['W', 'U', 'B', 'R', 'G'], oracle_text: 'This creature is all colors.' }],
].map(([n, x]) => ({ layout: 'normal', name: 'Defined', type_line: 'Creature — Wall', mana_cost: '{3}', cmc: 3, color_identity: [], keywords: [], ...x, _n: n }));
function probe(card, fi, out) {
  if (!/\bcop(?:y|ies) of\b[^\n]*\bexcept\b/i.test(oracleOf(card, fi))) return;
  const units = [...(isSpellFace(card, fi) ? [] : [{ kind: 'own', text: oracleOf(card, fi) }]), ...unitsOf(card, fi)];
  for (const u of units) {
    const line = u.text.split('\n').find(l => /\bcop(?:y|ies) of\b[^\n]*\bexcept\b/i.test(l) && !/\btokens?\b/i.test(l.split(/\bexcept\b/)[0])); if (!line) continue;
    const said = line.replace(/"[^"]*"/g, '').split(/\bexcept\b/)[1].split(/\.(?:\s|$)/)[0];
    if (/\bif\b/.test(said)) continue;
    const pt = /\b(\d+)\/(\d+)\b/.exec(said), color = /\b(?:it's|he's|she's|is|are) (?:an? )?(?:\d+\/\d+ )?(white|blue|black|red|green)\b/i.exec(said), plus = /\bother colou?rs\b/.test(said);
    if (!pt && !color) continue;
    for (const d of _DEFINED) {
      witnessBoard = false; let src, row;
      if (u.kind === 'own') src = row = addAs(card, fi, false, 'player_0'); else ({ src, row } = fireUnit(card, fi, u, 'player_0'));
      if (!row) continue;
      const w = Battlefield.addPermanent(d, { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
      const eff = Battlefield.effects.find(e => e.sourceId === row.id && e.type === EFFECT_TYPE.COPY); if (!eff) continue;
      yes(row); Battlefield.setCopySource(row.id, d);
      for (const l of listsOf(row, 'player_0', src.id).lists) setPick(row, l.q, l.ids.includes(src.id) ? src.id : w.id);
      Battlefield._invalidate();
      const st = [...Battlefield.getAllFinalStates().values()].find(s => s.copySource); if (!st) continue;
      if (pt && (st.power !== +pt[1] || st.toughness !== +pt[2]) && st.types.includes('Creature')) out({ w: 'power and toughness', a: `${d._n}: ${st.power}/${st.toughness}, said ${pt[0]}`, b: ' // ' + said });
      const code = color && { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[color[1].toLowerCase()];
      if (code && !plus && st.colors.join() !== code) out({ w: 'color', a: `${d._n}: ${st.colors.join('') || 'none'}, said ${color[1]}`, b: ' // ' + said });
    }
  }
}
