/* Turning cards over (CR 708, 712): a double-faced permanent can't be turned face down: Cyber Conversion does nothing, the menu says why and does it; put there face down it can't
   transform, and turned up it has its front face up. Any other permanent is turned down, and up again is what it was. */
const _CONVERT = { layout: 'normal', name: 'Convert', type_line: 'Instant', oracle_text: "Turn target creature face down. It's a 2/2 Cyberman artifact creature.", mana_cost: '{U}', cmc: 1, colors: ['U'], color_identity: ['U'], keywords: [] };
const _WEAVE = { layout: 'normal', name: 'Weave', type_line: 'Instant', oracle_text: 'Each other creature becomes a copy of target nonlegendary creature until end of turn.', mana_cost: '{U}', cmc: 1, colors: ['U'] };
const _PLAIN = { layout: 'normal', name: 'Plain Bear', type_line: 'Creature \u2014 Bear', oracle_text: '', mana_cost: '{1}{G}', cmc: 2, colors: ['G'], power: '2', toughness: '2' };
/* A creature that was a copy as it was turned face down has nothing of its own either (Ixidor under a Mirrorweave). */
function _downWhileCopy(card, out) {
  resetBoard();
  const p = addAs(card, 0, false, 'player_0');
  if (!p.printedTypes.includes('Creature') || Battlefield.turnStop(p.id, 'down')) return;
  const bear = Battlefield.addPermanent(_PLAIN, { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
  const weave = Battlefield.addSpell(_WEAVE, { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
  const eff = Battlefield.effects.find(e => e.sourceId === weave.id && e.type === EFFECT_TYPE.COPY);
  eff.params._copyTargetPermId = bear.id;
  Battlefield.setCopySource(weave.id, Battlefield.copiableCardOf(bear.id));
  Battlefield.syncCopies();
  if (!p._copied) return;   // (A God that is no creature: Nylea.)
  Battlefield.turnDown(p.id, 'manifest');
  Battlefield.syncCopies();
  const left = Battlefield.effects.filter(e => e.sourceId === p.id && e.type !== EFFECT_TYPE.COPY && !e._isCounterEffect);
  if (left.length) out({ w: 'face down while a copy, and it still has its own', a: left.map(e => e.desc).join(' / ').slice(0, 200) });
}
function probe(card, fi, out) {
  if (!fi && !isSpellFace(card, 0)) { _downWhileCopy(card, out); resetBoard(); }
  if (isSpellFace(card, fi)) return;
  const two = /^(?:transform|modal_dfc|double_faced_token)$/.test(card.layout || '') && (card.card_faces || []).length > 1;
  witnessBoard = false;
  const sig = (p) => { Battlefield._invalidate(); const s = Battlefield.getAllFinalStates().get(p.id); return s ? JSON.stringify([s.name, s.types, s.subtypes, s.supertypes, s.colors, s.power, s.toughness, s.abilities]) : 'none'; };
  const p = addAs(card, fi, false, 'player_0'), was = sig(p);
  const spell = Battlefield.addSpell(_CONVERT, { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
  const creature = JSON.parse(was)[1].includes('Creature');
  if (creature) {
    Battlefield.setTarget(spell.id, p.id);
    if (!!p.isFaceDown === two) out({ w: two ? 'double-faced, turned face down' : 'not turned face down', a: sig(p) });
    if (two && !Battlefield.faceNote(spell.id)) out({ w: 'no word on why' });
    Battlefield.removePermanent(spell.id);
    if (sig(p) !== was) out({ w: 'not as it was without the spell', a: was, b: sig(p) });
  }
  // (By hand it is done all the same, and said why the rules would not: cards-against.js.)
  if (!!Battlefield.againstRules(p.id, 'down') !== two) out({ w: two ? 'double-faced, turned down by hand without a word' : 'the menu says something against it' });
  if (!Battlefield.turnDown(p.id, 'morph')) out({ w: 'the menu refuses' });
  if (!p.isFaceDown) Battlefield.turnDown(p.id, 'manifest');
  if (!p.isFaceDown) { out({ w: 'cannot be manifested' }); return; }
  const down = sig(p);
  if (p.isTransformable && Battlefield.transform(p.id) || sig(p) !== down) out({ w: 'transforms while face down', a: down, b: sig(p) });
  Battlefield.setFaceDown(p.id);
  let front = was;
  if (two && fi) { if (isSpellFace(card, 0) || (card.card_faces[0].type_line || '').includes('Battle')) return; const q = addAs(card, 0, false, 'player_0'); front = sig(q); Battlefield.removePermanent(q.id); }
  if (two && fi) { const r = addAs(card, fi, false, 'player_0'); Battlefield.turnDown(r.id, 'manifest'); Battlefield.setFaceDown(r.id); if (sig(r) !== front) out({ w: 'not its front face when turned up', a: front, b: sig(r) }); }
  else if (sig(p) !== front) out({ w: 'not itself when turned up', a: front, b: sig(p) });
}
