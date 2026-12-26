/* What gives an emblem gives exactly that (CR 114): fired or cast, "You get an emblem with "…"" puts one emblem in the command zone of the player it names,
   with the abilities between the quotes and no others; it does what the same emblem added by hand does, the row itself nothing of it; a save keeps
   it, and removing the row takes it away. */
function probe(card, fi, out) {
  const printed = oracleOf(card, fi).replace(/\([^)]*\)/g, '');
  if (!/\bemblem with\b/i.test(printed) || /\bemblem\b/i.test(card.layout || '') || /\b(?:enchanted|equipped) \w+ has\b/i.test(printed)) return;
  witnessBoard = true;
  const wanted = printed.split('\n').filter(l => /\bemblem with\b/i.test(l));
  const units = unitsOf(card, fi).filter(u => /\bemblem with\b/i.test(u.text)), spell = isSpellFace(card, fi);
  if (!units.length) return out({ w: 'nothing to fire gives the emblem', a: wanted.join(' / ') });
  const board = () => JSON.stringify([...Battlefield.getAllFinalStates()].filter(([id]) => _isPermanent(Battlefield.getPermById(id))).map(([id, st]) =>
    [st.name, st.controller, st.types, st.subtypes, st.colors, st.abilities, st.power, st.toughness, st.traits]));
  const emblems = () => Battlefield.players.flatMap(pl => (pl.emblems || []).map(em => ({ pl: pl.id, text: em.card.oracle_text, perm: Battlefield.getPermById(em.permId) })));
  for (const u of units) {
    const f = fireUnit(card, fi, u, 'player_0');
    if (!f || !f.row) { out({ w: 'not fired', a: u.text }); continue; }
    if (spell && f.row.isModalSpell) Battlefield.setModalModeSelections(f.row.id, new Set(u.text.split('\n').filter(l => /^•/.test(l)).map((l, i) => /\bemblem with\b/.test(l) ? i : -1).filter(i => i >= 0)));
    const line = (spell ? wanted[0] : u.text), said = /\b(you|(?:target|each) [a-z ]+?) gets? an emblem with,? (.*)$/i.exec(line.replace(/\n/g, ' '));
    const who = said[1].toLowerCase(), other = Battlefield.players.find(pl => pl.id !== 'player_0').id;
    if (/^target/.test(who)) {
      if (emblems().length) out({ w: 'an emblem before its player is picked' });
      const kind = who === 'target player' ? 'player' : 'opponent', list = getPlayerCandidates(f.row.id, kind).map(p => p.id);
      if (!f.row[kind === 'player' ? '_targetsChosenPlayer' : '_targetsOpponentPlayer'] || list.includes('player_0') !== (kind === 'player')) out({ w: 'the wrong player list', a: kind });
      if (kind === 'player') Battlefield.setTargetPlayer(f.row.id, other); else Battlefield.setTargetOpponent(f.row.id, other);
    }
    const now = emblems(), owner = who === 'you' ? 'player_0' : other;
    if (now.length !== 1 || now[0].pl !== owner) { out({ w: 'emblems', a: JSON.stringify(now.map(e => [e.pl, e.text])) }); continue; }
    const letters = (s) => s.toLowerCase().replace(/[^a-z0-9{}+\/-]/g, ''), abilities = letters(now[0].text.split(_resolveCardFace(card, fi).name || card.name).join('this card'));
    const quoted = letters((line.match(/emblem with,? (["“'].*["”'])/i) || [])[1] ? line.match(/emblem with,? (["“'].*["”'])/i)[1].replace(/["”] and ["“]/g, ' ') : '');
    if (abilities !== quoted) out({ w: 'other abilities', a: now[0].text, b: ' // ' + quoted });
    if (now[0].perm.needsChosenCreatureType) Battlefield.setChosenCreatureType(now[0].perm.id, 'Bear');
    const withIt = board();
    const saved = JSON.parse(JSON.stringify(Battlefield.serialize())), rowTs = f.row.timestamp;
    Battlefield.restore(saved);
    if (emblems().length !== 1 || board() !== withIt) out({ w: 'another board after saving', a: String(emblems().length) });
    const row = Battlefield.permanents.find(p => p.timestamp === rowTs);
    Battlefield.removePermanent(row.id);
    if (emblems().length) out({ w: 'the emblem stays without its row' });
    const bare = board();
    Battlefield.activePlayerId = owner;
    const by = Battlefield.addEmblem({ name: 'By Hand', layout: 'emblem', type_line: 'Emblem', oracle_text: now[0].text, colors: [] });
    if (by.needsChosenCreatureType) Battlefield.setChosenCreatureType(by.id, 'Bear');
    Battlefield._invalidate();
    // (What else the ability does is no emblem's: only where giving it is all.)
    if (u.text.replace(/^[^"]*?emblem with[^\n]*/i, '').trim() === '' && !/\. .*emblem with/.test(u.text) && board() !== withIt) out({ w: 'not what that emblem does', a: now[0].text });
    if (/^(?:lands|artifacts|creatures|knights|[a-z]+s) you control (?:get|have)/i.test(now[0].text) && /creatures you control/i.test(now[0].text) && withIt === bare) out({ w: 'the emblem does nothing', a: now[0].text });
    Battlefield.activePlayerId = 'player_0';
  }
}
