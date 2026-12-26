/* A number worked out of a negative power or toughness is 0 (CR 107.1b): "+X/+X, where X is its power" never takes anything away. On a board where
   creatures of both sides are -2/-2, the card itself too if it is a creature, and the last card exiled with it, nothing it says or does lowers a power or toughness, and
   nothing with only "-X" in it raises one. (Doubling or tripling a negative power does: CR 701.10c.) */
const _DEBTOR = (side) => ({ layout: 'normal', name: 'Debtor ' + side, type_line: 'Legendary Artifact Creature — Human Elf Goblin Warrior', oracle_text: '', mana_cost: '{2}', cmc: 2, colors: ['R', 'G'], color_identity: ['R', 'G'], keywords: [], power: '-2', toughness: '-2' });
function probe(card, fi, out) {
  const text = oracleOf(card, fi).replace(/\([^)]*\)/g, '');
  if (!/[+-]X|\+\d+\/\+\d+ for each|\bX, where\b/.test(text) || !/\b(?:power|toughness)\b/i.test(text) || /power (?:and toughness )?(?:is|are)(?: each)? equal|base power|\b(?:double|triple|switch|exchange|copy of)\b/i.test(text)) return;
  // ("-X/-X" likewise adds nothing.)
  const minus = /[-−](?:X|\d+)\b/.test(text.replace(/^[-−+]\d+: |\[[-−+]?\w+\]:/gm, '')), plus = /\+(?:X|\d+)\b/.test(text);
  if (minus && plus) return;
  let debtors = [];
  const low = JSON.parse(JSON.stringify(card)), face = low.card_faces && low.card_faces[fi] || low;
  for (const f of [low, face]) if (f.power !== undefined && /^\d+$/.test(f.power)) { f.power = '-2'; f.toughness = '-2'; }
  SETUP = () => {
    debtors = [0, 1].map(k => { Battlefield.activePlayerId = PID(k); return Battlefield.addPermanent(_DEBTOR(k), { suppressPrompt: true, controller: PID(k), owner: PID(k) }).id; });
    Battlefield.activePlayerId = 'player_0';
  };
  const pt = () => { Battlefield._invalidate(); const st = Battlefield.getAllFinalStates(); return new Map([...st].filter(([id, s]) => _isPermanent(Battlefield.getPermById(id)) && (s.types || []).includes('Creature')).map(([id, s]) => [id, [s.power, s.toughness, s.name]])); };
  const worse = (was, now, what) => { for (const [id, [p, t, n]] of now) { const w = was.get(id); if (w && (minus ? p > w[0] || t > w[1] : p < w[0] || t < w[1])) return out({ w: what, a: `${n} goes from ${w[0]}/${w[1]} to ${p}/${t}`, b: ' // ' + text.replace(/\n/g, ' / ') }); } };
  try {
    witnessBoard = true;
    for (const u of [{ kind: 'static' }, ...unitsOf(low, fi)]) {
      witnessBoard = true;
      let row, src;
      if (u.kind === 'static') {
        if (isSpellFace(card, fi)) continue;
        resetBoard(); const was = pt(), reset = resetBoard; resetBoard = () => {};
        try { src = row = addAs(low, fi, false, 'player_0'); } finally { resetBoard = reset; }
        was.set(src.id, [-2, -2, src.name]);
        worse(was, pt(), 'on the board');
        if (/exiled/.test(text)) { Battlefield.addToExile(_DEBTOR(0), { exiledWithId: src.id }); worse(was, pt(), 'a card exiled with it'); }
        const list = listsOf(row, 'player_0', src.id).lists[0];
        if (list && list.ids.length) { const at = list.ids.find(id => debtors.includes(id)); if (at) { const w2 = pt(); setPick(row, list.q, at); worse(w2, pt(), 'attached'); } }
        continue;
      }
      const f = fireUnit(low, fi, u, 'player_0'); if (!f || !f.row) continue;
      if (u.kind === 'spell') { yes(f.row); } 
      const base = new Map([...pt()].map(([id, v]) => [id, debtors.includes(id) || id === f.src.id ? [-2, -2, v[2]] : v]));
      pickPlayers(f.row, 'player_0', 1);
      worse(base, pt(), u.kind + ' fired');
      const lists = listsOf(f.row, 'player_0', f.src.id).lists;
      for (const l of lists) { const at = l.ids.find(id => debtors.includes(id)); if (at) setPick(f.row, l.q, at); }
      worse(base, pt(), u.kind + ' with its targets');
    }
  } finally { SETUP = null; }
}
