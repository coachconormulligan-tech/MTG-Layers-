/* Turning cards over (CR 708, 712): a double-faced permanent can't be turned face down, by the menu or by Cyber Conversion; put there face down it can't
   transform, and turned up it has its front face up. Any other permanent is turned down, and up again is what it was. */
const _CONVERT = { layout: 'normal', name: 'Convert', type_line: 'Instant', oracle_text: "Turn target creature face down. It's a 2/2 Cyberman artifact creature.", mana_cost: '{U}', cmc: 1, colors: ['U'], color_identity: ['U'], keywords: [] };
function probe(card, fi, out) {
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
  if (Battlefield.turnDown(p.id, 'morph') === two) out({ w: two ? 'double-faced, the menu turns it down' : 'the menu refuses' });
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
