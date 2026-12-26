/* An ability that has begun to apply goes on in the later layers after its source has lost it, and only that ability does (CR 613.6): a permanent with
   "All permanents lose all abilities" beside it does the same as one with only those of its lines that change a type, a color, a text or control. */
const _DOWN = { name: 'Rival Down', type_line: 'Enchantment', layout: 'normal', oracle_text: 'All permanents lose all abilities.', mana_cost: '{2}', cmc: 2, colors: [], color_identity: [], keywords: [] };
const _lineSig = (st) => JSON.stringify([st.types, st.subtypes, [...(st.colors || [])].sort(), st.power, st.toughness, st.abilities, (st.traits || []).filter(t => !/Enchanted|Equipped/.test(t)), st.controller]);
function _underDown(card, text, fi) {
  const c = JSON.parse(JSON.stringify(card)); c.oracle_text = text;
  witnessBoard = true;
  const own = addAs(c, fi, false, 'player_0'); pickPlayers(own, 'player_0', 1); yes(own);
  Battlefield.addPermanent(_DOWN, { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
  Battlefield._invalidate();
  return [...Battlefield.getAllFinalStates()].filter(([id]) => _isPermanent(Battlefield.getPermById(id))).map(([, st]) => [st.name, _lineSig(st)]);
}
const _isEarly = (e) => parseInt(e.layer) <= 5 && !e._isCounterEffect;
function probe(card, fi, out) {
  if (card.card_faces || /\bSaga\b/.test(card.type_line) || isSpellFace(card, fi) || /^(?:LEVEL|STATION)\b|^\d+\+ \|/m.test(card.oracle_text || '')) return;
  const lines = (card.oracle_text || '').split('\n'); if (lines.length < 2) return;
  const effectsOf = (text) => { const c = JSON.parse(JSON.stringify(card)); c.oracle_text = text; const own = addAs(c, fi, false, 'player_0'); return Battlefield.effects.filter(x => x.sourceId === own.id); };
  const all = effectsOf(card.oracle_text); if (!all.some(_isEarly) || !all.some(e => parseInt(e.layer) >= 6)) return;
  // (A line that gives nothing by itself stays: "As this enters, choose a color".)
  const kept = lines.filter(l => { const e = effectsOf(l); return !e.length || e.some(_isEarly); });
  if (kept.length === lines.length) return;
  const full = _underDown(card, card.oracle_text, fi), few = _underDown(card, kept.join('\n'), fi);
  const at = full.findIndex(([, v], i) => !few[i] || few[i][1] !== v);
  if (at >= 0) out({ w: 'a lost line goes on, or a kept one stops', a: full[at].join(' '), b: ' // ' + (few[at] || []).join(' ') + ' // ' + card.oracle_text.replace(/\n/g, ' / ').slice(0, 260) });
}
