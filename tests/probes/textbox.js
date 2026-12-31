/* The text box of every permanent card (textBoxParagraphs, cards-textbox.js): with nothing gained it is the card's own lines as printed; with haste, a static
   ability, a trigger, a mana ability and equip gained, its own lines keep their order and each of these stands where cards print it. */
function probe(card, fi, out) {
  if (isSpellFace(card, fi)) return;
  const perm = addAs(card, fi, false, 'player_0'), st = { landLines: _typeLineMana(perm.printedSubtypes || [], perm.oracleText) }, has = perm.printedAbilities || [];
  // (The mana abilities of its land types, which no text prints, are on top, whatever their place in the list.)
  const own = [...has.filter(l => st.landLines.includes(l)), ...has.filter(l => !st.landLines.includes(l))];
  const words = (l) => _isKeywordLine(l) ? _abilitiesOnLine(l) : [l], printed = own.flatMap(words);
  if (textBoxParagraphs(has, has, st).map(p => p.map(w => w.text).join('|')).join('\n') !== own.map(l => words(l).join('|')).join('\n')) out({ w: 'not as printed', a: own.join(' / ') });
  // (Words no card has, but haste.)
  const gained = ['Equip {97}', '{T}: Add {C}{C}{C}{C}{C}{C}{C}.', 'Whenever you sneeze, draw a card.', 'Creatures you sneeze at get +1/+1.', 'Haste'];
  const paras = textBoxParagraphs([...own, ...gained], own, st), all = paras.flat();
  const left = all.filter(w => !gained.includes(w.line) || (w.text === 'Haste' && own.includes('Haste') && w.line === 'Haste')).map(w => w.text);
  if (printed.some(w => /^haste$/i.test(w))) return;
  const say = () => paras.map(p => p.map(w => w.text.slice(0, 60)).join(', ')).join(' / ');
  if (left.join('\n') !== printed.join('\n')) out({ w: 'its own lines moved', a: say() });
  if (paras.some((p, i) => gained.includes(p[0].line) && /^\u2022/.test(((paras[i + 1] || [])[0] || {}).line || ''))) out({ w: 'stands between an ability and its modes', a: say() });
  const order2 = textBoxOrder([...own, ...gained], own, st);
  if ([...order2].sort((a, b) => a - b).join() !== [...own, ...gained].map((_, i) => i).join() || order2.filter(i => i < own.length).some((x, i) => x !== i)) out({ w: 'the inspector would lose or move a line', a: order2.join() + ' ' + say() });
  const kind = (l) => /^(?:Equip|Crew|Cycling|Reconfigure|Unearth)\b(?!.*\.$)/.test(l) ? 4 : /^(?:When|Whenever|At the)\b(?! you cast this)/.test(l) ? 2 : /^[^".:\u2014]*: .*\badds?\b(?!.*\btarget\b)/i.test(l) ? 3 : /^[^".:\u2014]*: /.test(l) ? 3.5 : 0;
  const at = (t) => all.findIndex(w => w.text === t), order = [4, 3, 2, 1, 0].map(i => at(gained[i]));
  // (Out of that order only to stand right under the card's own ability of its kind, on a card that prints its lines in another.)
  const grouped = (x) => x > 0 && kind(all[x].line) >= 2 && (() => { let k = x - 1; while (k > 0 && /^\u2022/.test(all[k].line)) k--; return !gained.includes(all[k].line) && kind(all[k].line.replace(/^[^".:]*? \u2014 /, '').replace('you cast this', '')) === kind(all[x].line); })();
  // (Or right above it: a mana ability for {C}, and a trigger above the card's own "When this creature dies".)
  const above = (x) => { const o = all[x + 1]; return !!o && !gained.includes(o.line) && _textPlace(o.line) === _textPlace(all[x].line); };
  if (order.some((x, i) => x < 0 || (i && x < order[i - 1] && !grouped(x) && !grouped(order[i - 1]) && !above(x) && !above(order[i - 1]) && !printed.some(l => /^(?:LEVEL|\d+\+ \||[IVX]+(?:, [IVX]+)* \u2014)/.test(l))))) out({ w: 'gained out of order', a: say() });
  // The card's own line right above each of these is none that cards print below it (read here by its first words alone).
  if (!own.some(l => /^(?:LEVEL|\d+\+ \||[IVX]+(?:, [IVX]+)* \u2014)|^[^".]*: Level \d/.test(l))) [4, 3, 2, 1].forEach((g, i) => {
    let k = at(gained[g]) - 1;
    while (k >= 0 && (gained.includes(all[k].line) || /^\u2022/.test(all[k].line))) k--;   // (A mode goes with the line it is a mode of.)
    if (k >= 0 && kind(all[k].line) > i && !st.landLines.includes(all[k].line)) out({ w: gained[g] + ' stands too low', a: say() });
  });
  // A card with a line of keywords has haste in one of those.
  const lines = own.slice(0, (own.findIndex(l => /^LEVEL\b|^\d+\+ \||: Level \d/.test(l)) + 1 || own.length + 1) - 1).filter(l => /^(?:flying|trample|vigilance|menace|reach|deathtouch|lifelink|first strike|double strike|defender|indestructible)(?:, |$)/i.test(l) && l.length <= 40);
  if (lines.length && !paras.some(p => p.length > 1 && p.some(w => w.text === 'Haste'))) out({ w: 'haste is not beside its keywords', a: say() });
}
