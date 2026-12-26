/* An opened layer says an effect in the card's own words (effectWords, cards-words.js): the sentence must be the one that makes the effect. Without it
   the card has one such effect fewer; and no effect of a card's text is left without its words. */
function probe(card, fi, out) {
  const isSpell = isSpellFace(card, fi), face = _resolveCardFace(card, fi) || card;
  if (!face.oracle_text || (card.card_faces || []).some(f => (f.type_line || '').includes('Room'))) return;
  // (Read alone, their other line gives the same: the Runes. One sentence stands in for the other: "instead".)
  if (/^Rune of /.test(face.name) || /\binstead\b/i.test(face.oracle_text)) return;
  const read = (c) => { const p = addAs(c, fi, isSpell, 'player_0'); return { p, own: Battlefield.effects.filter(e => e.sourceId === p.id && !_isInertEffect(e) && !e._isCounterEffect && !e._isEquipTargetEff && !e._isAttachHolder) }; };
  const kind = (e) => [e.layer, e.type, e.scope, _sigVal(e.params || {})].join('|'), many = (list, k) => list.filter(e => kind(e) === k).length;
  resetBoard();
  const { p, own } = read(card), states = Battlefield.getAllFinalStates(), seen = new Set();
  const printed = _stripReminderText(face.oracle_text).split('\n'), same = printed.length === _stripReminderText(p.oracleText).split('\n').length;
  const said = own.map(e => ({ e, at: _wordsOf(e, states), words: effectWords(e, states) }));   // (before the board is read again)
  for (const { e, at, words } of said) {
    if (/^(?:Station \d+\+|LEVEL \d+[^:]*|Unleash): |while it isn't on the battlefield/i.test(e.desc || '')) continue;   // (said in the site's words)
    if (!at) { out({ w: 'no words', a: e.layer + ' ' + (e.desc || '').slice(0, 200) }); continue; }
    const key = kind(e) + at.line + '|' + at.i;
    if (!same || seen.has(key)) continue;
    seen.add(key);
    const sentences = _splitSentencesOutsideQuotes(printed[at.line].replace(/"/g, '"'));
    if (sentences.length !== at.sentences.length) continue;
    const without = printed.map((l, i) => i === at.line ? sentences.map((s, j) => j === at.i ? 'Draw a card.' : s).join(' ') : l).join('\n');
    const left = read(withOracle(card, fi, without)).own;
    if (many(left, kind(e)) >= many(own, kind(e))) out({ w: 'not the sentence', a: e.layer + ' ' + (e.desc || '').slice(0, 120), b: words });
  }
  if (isSpell) return;
  // What is fired has its words too, and what is still said in the site's own reads as a sentence.
  for (const u of unitsOf(card, fi)) {
    resetBoard();
    witnessBoard = false;
    const { row } = fireUnit(card, fi, u, 'player_0');
    if (!row) continue;
    const now = Battlefield.getAllFinalStates();
    for (const e of Battlefield.effects) {
      if (e.sourceId !== row.id || _isInertEffect(e) || e._isCounterEffect || e._isEquipTargetEff || e._isAttachHolder) continue;
      const words = effectWords(e, now);
      const given = _effectTokens(e).filter(t => t.length > 3), holds = (text) => given.some(t => text.toLowerCase().includes(t));
      // (What a keyword such as earthbend means, and "the chosen ability", are not in the sentence.)
      if (words && !holds(words) && !/\bearthbend\b|\bchosen ability\b/i.test(words) && holds(row.abilityFullText || row.oracleText || '')) out({ w: 'fired, other words', a: e.layer + ' ' + (e.desc || '').slice(0, 160), b: words.slice(0, 200) });
      if (!words) out({ w: 'fired, no words', a: e.layer + ' ' + (e.desc || '').slice(0, 160), b: (row.abilityFullText || row.oracleText || '').slice(0, 160) });
    }
  }
}
