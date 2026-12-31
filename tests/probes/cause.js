/* The words an opened layer marks in a sentence (causeSpans, cards-words.js): some are marked for every effect, and where the effect gives a plain
   color or power and toughness that the sentence says, it is that and not another. */
function probe(card, fi, out) {
  resetBoard();
  const p = addAs(card, fi, isSpellFace(card, fi), 'player_0'), states = Battlefield.getAllFinalStates();
  for (const e of Battlefield.effects) {
    if (e.sourceId !== p.id || _isInertEffect(e) || e._isCounterEffect || e._isEquipTargetEff || e._isAttachHolder) continue;
    const words = effectWords(e, states);
    if (!words) continue;
    const spans = causeSpans(words, [e]), marked = spans.map(([a, b]) => words.slice(a, b)), P = e.params || {};
    if (!marked.length || marked.some(m => !m.trim())) { out({ w: 'nothing marked', a: e.layer + ' ' + (e.desc || '').slice(0, 160), b: words.slice(0, 200) }); continue; }
    const outside = words.replace(/"[^"]*"/g, '');
    const wants = [...(P.colors || []).map(c => _COLOR_NAMES[c]), ...(e.type === EFFECT_TYPE.SET_PT && Number.isFinite(P.power) && Number.isFinite(P.toughness) ? [`${P.power}/${P.toughness}`] : [])];
    for (const w of wants) if (w && new RegExp(`(?<![\\w+/-])${w}(?![\\w/])`, 'i').test(outside) && !marked.some(m => m.toLowerCase().includes(w))) out({ w: 'other words marked', a: w + ' in ' + words.slice(0, 200), b: marked.join(' | ') });
  }
}
