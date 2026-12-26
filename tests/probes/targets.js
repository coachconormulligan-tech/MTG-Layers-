/* "Can't be the target of …" (CR 115, 601.2c) keeps a permanent out of the lists it names and out of no other: spells, activated and triggered abilities
   and Auras of each color, by either player, are aimed at every permanent the rule reaches. What the rule stops is read here from the card's own words. */
const _AIM = 'arget permanent becomes blue until end of turn.';
const _aimCard = (kind, color, artifact) => ({ layout: 'normal', name: 'Aim', mana_cost: '{1}', cmc: 1, colors: color ? [color] : [], color_identity: [], keywords: [],
  ...(kind === 'spell' ? { type_line: 'Instant', oracle_text: 'T' + _AIM } : kind === 'aura' ? { type_line: 'Enchantment — Aura', oracle_text: 'Enchant permanent\nEnchanted permanent is blue.' }
    : { type_line: artifact ? 'Artifact' : 'Enchantment', oracle_text: kind === 'activated' ? '{1}: T' + _AIM : 'When this permanent enters, t' + _AIM }) });
const _COLOR_WORD = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
/* Do those words stop it? */
function _wordsStop(words, a, byOpponent) {
  const isSpell = a.kind === 'spell' || a.kind === 'aura';
  if (/that can target only|unless it attacked/.test(words)) return null;
  if (/opponents control/.test(words) && !byOpponent) return false;
  if (isSpell ? !/\bspells\b/.test(words) : !/\babilities\b/.test(words)) return false;
  if (/^activated|or activated/.test(words) && a.kind === 'triggered') return false;
  if (/\baura\b/.test(words)) return a.kind === 'aura';
  if (/\bartifact sources\b/.test(words)) return a.artifact;
  const named = Object.entries(_COLOR_WORD).filter(([, w]) => new RegExp('\\b(?:non)?' + w + '\\b').test(words)).map(([c]) => c);
  if (!named.length) return true;
  return /\bnon(?:white|blue|black|red|green)\b/.test(words) !== named.includes(a.color);
}
function probe(card, fi, out) {
  const text = oracleOf(card, fi).replace(/\([^)]*\)/g, ''), rules = [...text.matchAll(/can't be the targets? of ([^.\n]+)/gi)].map(m => m[1].toLowerCase());
  if (!rules.length || /^Cards in graveyards/m.test(text)) return;
  const words = rules[0].replace(/ and can't be enchanted.*$/, '').replace(/ this turn$/, '');
  for (const u of [{ kind: 'static' }, ...unitsOf(card, fi)]) {
    witnessBoard = true; let src, row;
    if (u.kind === 'static') { if (isSpellFace(card, fi)) continue; src = row = addAs(card, fi, false, 'player_0'); }
    else { if (!/can't be the target/i.test(u.text)) continue; ({ src, row } = fireUnit(card, fi, u, 'player_0')); }
    if (!row) continue;
    const mode = (row.modalModeTexts || []).findIndex(t => /can't be the target/i.test(t)); if (mode >= 0) Battlefield.setModalModeSelections(row.id, new Set([mode]));
    for (const l of listsOf(row, 'player_0', src.id).lists) { const at = l.ids.find(id => id !== src.id); if (at) setPick(row, l.q, at); }
    Battlefield._invalidate();
    const reached = [...Battlefield.getAllFinalStates()].filter(([id, st]) => _isPermanent(Battlefield.getPermById(id))
      && ((st.traits || []).some(t => /^Can't be the target/.test(t)) || id === src.id && /^(?:this [a-z]+) can't be the target/im.test(st.abilities.join('\n')))).map(([id]) => id);
    if (!reached.length) { if (u.kind !== 'static' || !unitsOf(card, fi).length) out({ w: 'nobody reached', a: u.text || text.slice(0, 200) }); continue; }
    for (const kind of ['spell', 'aura', 'activated', 'triggered']) for (const color of ['', 'W', 'U', 'B', 'R', 'G']) for (const artifact of kind === 'activated' || kind === 'triggered' ? [false, true] : [false]) for (const side of [0, 1]) {
      const by = PID(side), a = { kind, color, artifact }; Battlefield.activePlayerId = by;
      const p = Battlefield[kind === 'spell' ? 'addSpell' : 'addPermanent'](_aimCard(kind, color, artifact), { suppressPrompt: true, controller: by, owner: by });
      const st = Battlefield.getAllFinalStates(), ab = p.printedAbilities;
      const t = kind === 'triggered' ? Battlefield.triggersOf(p.id, ab)[0] : kind === 'activated' ? Battlefield.extractActivatedAbilities(ab)[0] : null;
      const r = !t ? p : kind === 'triggered' ? Battlefield.addTriggeredAbility(p.id, t.index, t.effectText, t.fullText, st) : Battlefield.addActivatedAbility(p.id, t.index, t.effectText, t.fullText, st);
      const ids = (getTargetCandidates(r.id, { kind: 'single' }).candidates || []).map(c => c.id);
      for (const id of reached.slice(0, 3)) {
        const own = Battlefield.getAllFinalStates().get(id).controller;
        // ("Your opponents" are those of whoever controls the rule, for a permanent's own rule its controller.)
        const should = _wordsStop(words, a, by !== (id === src.id ? own : 'player_0'));
        if (should !== null && ids.includes(id) === should) { out({ w: should ? 'listed' : 'left out', a: `${color || 'colorless'} ${artifact ? 'artifact ' : ''}${kind} of player ${side + 1}`, b: ' // ' + words }); break; }
      }
      if (r !== p) Battlefield.removePermanent(r.id); Battlefield.removePermanent(p.id);
    }
  }
}
