/* "… is a green Elk creature" replaces every card type the permanent had (CR 205.1a); "… becomes a 2/2 Golem artifact creature" keeps them and replaces only its
   creature types (CR 205.1b), as "in addition to its other types" and "it's still a land" keep them all. Every permanent is made an enchantment first, so each has
   a type more to lose. Read from the card's words, not asked of the parser. */
const _ALL_ENCHANTMENTS = { layout: 'normal', name: 'Everythinglow', type_line: 'Enchantment', mana_cost: '{3}', cmc: 3, colors: [], color_identity: [], keywords: [],
  oracle_text: 'All permanents are enchantments in addition to their other types.' };
SETUP = () => { Battlefield.addPermanent(_ALL_ENCHANTMENTS, { suppressPrompt: true, controller: 'player_0', owner: 'player_0' }); };
const _MADE_RE = /\b(?:is|are|becomes?) (?:an? )?(?:(?:legendary|snow|colorless|white|blue|black|red|green|and|[\dX]+\/[\dX]+|[A-Z][\w'-]+),? )*(artifact )?creatures?\b/;
function probe(card, fi, out) {
  const own = isSpellFace(card, fi) ? [] : [{ kind: 'own', text: oracleOf(card, fi).split('\n').filter(l => !/^(?:when|whenever|at) |^[^"]*?: /i.test(l)).join('\n') }];
  if (!/\bcreatures?\b/.test(oracleOf(card, fi))) return;
  for (const u of [...own, ...unitsOf(card, fi)]) {
    const text = String(u.text).replace(/\([^)]*\)/g, '').replace(/["“][^"”]*["”]/g, '""');
    const said = text.split(/(?<=\.)\s|\n/).filter(s => _MADE_RE.test(s.replace(/\b(?:if|as long as|while|unless|whenever|when)\b[^,.]*/gi, '')));
    if (said.length !== 1 || /\bin addition to\b|\bstill\b|\bcop(?:y|ies)\b|\btokens?\b|\bface[ -]down\b|\bnot an?\b|\bisn't\b|\bchoice\b|\bonto the battlefield\b/i.test(text)) continue;
    const m = _MADE_RE.exec(said[0].replace(/\b(?:if|as long as|while|unless|whenever|when)\b[^,.]*/gi, '')), keeps = !!m[1] && !/\bloses? all (?:other )?(?:[a-z]+, )*card types\b|\bother abilities, card types\b/i.test(said[0]);
    witnessBoard = true;
    let src, row;
    if (u.kind === 'own') src = row = addAs(card, fi, false, 'player_0'); else ({ src, row } = fireUnit(card, fi, u, 'player_0'));
    if (!row) continue;
    yes(row); pickPlayers(row, 'player_0', 1);
    const used = new Set();
    for (const l of listsOf(row, 'player_0', src.id).lists) { const id = l.ids.find(i => !used.has(i)); if (id) { used.add(id); setPick(row, l.q, id); } }
    const now = Battlefield.getAllFinalStates(), had = new Map([...now].map(([id, s]) => [id, s]));
    const mine = Battlefield.effects.filter(e => e.sourceId === row.id && e.layer === '4'), was = mine.map(e => e.disabled);
    mine.forEach(e => { e.disabled = true; }); Battlefield._invalidate();
    const before = Battlefield.getAllFinalStates(); mine.forEach((e, i) => { e.disabled = was[i]; }); Battlefield._invalidate();
    for (const [id, st] of had) {
      const b = before.get(id); if (!b || id === row.id && u.kind !== 'own' || b.types.join() + '|' + b.subtypes.join() === st.types.join() + '|' + st.subtypes.join()) continue;
      const kept = b.types.filter(t => t !== 'Creature' && (t !== 'Artifact' || !m[1])).filter(t => st.types.includes(t)), gone = b.types.filter(t => !st.types.includes(t));
      if (keeps ? gone.length : kept.length) { out({ w: keeps ? 'loses a type it keeps' : 'keeps a type it loses', a: `${whoIs(id, 'player_0', src.id)}: ${b.types.join(' ')} — ${b.subtypes.slice(0, 4).join(' ')} -> ${st.types.join(' ')} — ${st.subtypes.slice(0, 4).join(' ')}`, b: ' // ' + said[0].slice(0, 200) }); break; }
      const old = m[1] && b.subtypes.filter(s => TypeCatalog.isCreatureType(s) && st.subtypes.includes(s) && !new RegExp('\\b' + s + '\\b').test(said[0]));
      if (old && old.length && !st.isAllCreatureTypes && /[A-Z][\w'-]+ (?:[A-Z][\w'-]+ )*artifact creature/.test(m[0])) { out({ w: 'keeps a creature type it had', a: old.join(' '), b: ' // ' + said[0].slice(0, 200) }); break; }
    }
  }
}
