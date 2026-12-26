/* "+X/+X", "-X/-Y": an amount no number, count, choice or box stands behind is a boost of +0/+0 that says nothing (Snowblind's "-X/-Y", 2026-12-26).
   Also a rule of the card that says "Except for …" must reach somebody (Akron Legionnaire). */
function probe(card, fi, out) {
  const face = _resolveCardFace(card, fi) || card, text = String(face.oracle_text || '').replace(/\([^)]*\)/g, '');
  if (!/[+-][XY]\/[+-]?[XY\d]|[+-]?\d\/[+-][XY]|\bexcept for\b/i.test(text)) return;
  const empty = (id) => Battlefield.effects.filter(e => e.sourceId === id && e.type === EFFECT_TYPE.MODIFY_PT && !_isInertEffect(e) && !e._isEquipTargetEff && !e._isAttachHolder &&
    e.params && !e.params.power && !e.params.toughness && Object.keys(e.params).every(k => k === 'power' || k === 'toughness'));
  const amounts = (t) => (t.match(/[+-][XY]\/[+-][XY0]|[+-]0\/[+-][XY]/g) || []).length;
  resetBoard();
  if (!isSpellFace(card, fi)) {
    const p = addAs(card, fi, false, 'player_0');
    const own = text.split('\n').map(l => _stripAbilityWord(l)).filter(l => !/^(?:\u2022|\{TK\})/.test(l) && !/\bWhen(?:ever)?\b/.test(l) && amounts(l.replace(/["\u201c][^"\u201d]*["\u201d]/g, '')) && !_isTriggeredSentence(l) && !/^[^"\u201c]*:/.test(l)).join('\n');
    const read = Battlefield.effects.some(e => e.sourceId === p.id && e.type === EFFECT_TYPE.MODIFY_PT && !_isInertEffect(e) && !e._isEquipTargetEff && !e._isAttachHolder);
    if (own && (!read || empty(p.id).length)) out({ w: 'an amount of its own not read', a: own.slice(0, 260) });
    const except = text.split('\n').find(l => /^Except for\b/i.test(l));
    if (except && !Battlefield.effects.some(e => e.sourceId === p.id)) out({ w: 'a rule with an exception does nothing', a: except });
  }
  for (const u of unitsOf(card, fi)) {
    witnessBoard = true;
    const { row } = fireUnit(card, fi, u, 'player_0'); if (!row) continue;
    // (Counted as it was fired, and nothing there to count: 0 is right.)
    if (amounts(String(u.text || '')) && !/, where X is\b/i.test(text) && empty(row.id).length) out({ w: 'an amount not read', a: String(u.text).slice(0, 260) });
  }
}
