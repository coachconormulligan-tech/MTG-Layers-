/* How many modes each modal spell and trigger lets one choose, against its header read here (CR 700.2), never by the site's reader. Where the header has an
   "If …, choose both instead", on a board where that is so and on one where it is not. A trigger that may have several modes must be one row, and each of
   its modes alone must do what the same words do as a trigger of one mode. */
const M_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
function headerSays(head, n) {
  const h = head.replace(/\([^)]*\)/g, '').trim(), lim = (max, min, budget) => ({ min, max: budget ? Infinity : Math.min(max, n), budget: budget || 0 });
  const of = (w) => {
    if (/^one or both/i.test(w)) return lim(2, 1);
    if (/^one or more/i.test(w)) return lim(99, 1);
    if (/^any number/i.test(w)) return lim(99, 0);
    if (/^both/i.test(w)) return lim(2, 0);
    let m = /^up to (\w+) \{P\} worth/i.exec(w); if (m) return lim(99, 0, M_NUM[m[1].toLowerCase()]);
    m = /^(?:up to )?(\w+)/i.exec(w); if (m && M_NUM[m[1].toLowerCase()]) return lim(M_NUM[m[1].toLowerCase()], 0);
    return null;                                                     // (X, "up to that many": judged by hand)
  };
  if (/^spree\b/i.test(h)) return { plain: lim(99, 1), repeat: false };
  const c = /\bchoose ([^.\u2014]+)/i.exec(h); if (!c) return null;
  const plain = of(c[1]); if (!plain) return null;
  const i = /\bif ([^.]+?), (you may )?(?:you )?choose ([^.]+?) instead\b/i.exec(h), repeat = /same mode more than once/i.test(h);
  if (repeat && !plain.budget) { const m = /\bchoose (?:up to )?(\w+)/i.exec(h); plain.max = M_NUM[m[1].toLowerCase()] || plain.max; }
  return { plain, repeat, met: i ? { ...of(i[3]), ...(i[2] ? { min: 1 } : {}) } : null, when: i ? i[1] : '' };
}
/* A board where the header's "if" is so: put there by its words. */
function meetHeader(when, card) {
  if (/a commander/i.test(when)) { const p = Battlefield.addPermanent(witnessCard(['Boss', 'Legendary Creature \u2014 Soldier', ['W'], ''], 'player_0'), { suppressPrompt: true, controller: 'player_0', owner: 'player_0' }); Battlefield.commanders.push({ card: null, name: p.name, imageUri: null, castCount: 0, linkedPermId: p.id }); }
  for (const [re, type] of [[/a Wizard/i, 'Creature \u2014 Wizard'], [/an artifact/i, 'Artifact'], [/an enchantment/i, 'Enchantment']]) if (re.test(when)) Battlefield.addPermanent(witnessCard(['Met ' + type, type, [], ''], 'player_0'), { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
  if (/you don't own/i.test(when)) Battlefield.addPermanent(witnessCard(['Taken', 'Creature \u2014 Bear', ['G'], ''], 'player_0'), { suppressPrompt: true, controller: 'player_0', owner: PID(1) });
  if (/graveyard/i.test(when)) for (const p of Battlefield.players) for (let k = 0; k < 9; k++) Battlefield.addToGraveyard(p.id, { name: 'Dead ' + k, type_line: ['Creature \u2014 Bear', 'Artifact', 'Enchantment', 'Land'][k % 4], oracle_text: '', colors: [], cmc: 1 });
  if (/max speed/i.test(when)) Battlefield.players[0].gameState.hasMaxSpeed = true;
  if (/no cards in hand/i.test(when)) Battlefield.players[0].gameState.handSize = 0; else if (/cards? in hand/i.test(when)) Battlefield.players[0].gameState.handSize = 7;
  Battlefield._invalidate();
}
function probe(card, fi, say) {
  witnessBoard = true;
  const spell = isSpellFace(card, fi), text = _stripReminderText(oracleOf(card, fi)), lines = text.split('\n');
  const isMode = (l) => spell ? /^\s*(?:\u2022|\+\s*\{|(?:\{P\})+\s*\u2014)/.test(l) : /^\s*\u2022/.test(l);
  const at = lines.findIndex((l, i) => !isMode(l) && /\b(?:choose|spree)\b/i.test(l) && isMode(lines[i + 1] || '') && (spell || (/(?:^|\u2014\s*)(?:when(?:ever)?|at)\b/i.test(l) && !/"/.test(l))));
  if (at < 0 || /\bentwine\b|\bescalate\b/i.test(text)) return;
  let n = 0; while (isMode(lines[at + 1 + n] || '')) n++;
  const says = headerSays(lines[at], n);
  if (!says || /\bat random\b/i.test(lines[at])) return;
  const bad = (code, more) => say({ w: code, a: more || '', b: lines[at] });
  const fire = (met, limits) => {
    witnessBoard = !limits;   // (the witnesses alone meet "if you control an artifact and an enchantment")
    SETUP = () => { if (limits) Battlefield.addPlayer('Opponent'); Battlefield.players[0].gameState.handSize = 3; Battlefield.players[0].gameState.hasMaxSpeed = false; if (met) meetHeader(says.when, card); };
    try {
      if (spell) return { row: addAs(card, fi, true, 'player_0') };
      const src = addAs(card, fi, false, 'player_0'), states = Battlefield.getAllFinalStates();
      const head = _modalTriggerHeader(lines[at]), t = Battlefield.triggersOf(src.id, (states.get(src.id) || {}).abilities || []).find(x => x.options && x.options.length === n && (!head || true));
      if (!t) return { row: null, src };
      if (!t.severalText) return { row: null, src, single: true, t };
      return { row: Battlefield.addTriggeredAbility(src.id, t.index, t.severalText, t.fullText, states), src, t };
    } finally { SETUP = null; }
  };
  const same = (got, want) => got.min === want.min && got.max === want.max && (got.budget || 0) === want.budget && !!got.repeat === says.repeat;
  const show = (l) => `${l.min}-${l.max}${l.budget ? ' of ' + l.budget + ' {P}' : ''}${l.repeat ? ' repeat' : ''}`;
  if (!spell && !lines[at].match(/[.\u2014]\s*$/)) return;
  const judge = (met, want) => {
    const { row, single, src } = fire(met, true);
    if (!spell && want.max === 1 && !says.met) { if (row) bad('one-mode-as-several'); return; }
    if (!row) { if (/^[IVX, ]+\s*\u2014/.test(lines[at]) || /\btransform|\bStation\b/i.test(text)) return; return bad(single ? 'several-as-one-mode' : 'not-offered'); }
    const slot = row.modalRule && row.modalRule.instead && row.modalRule.instead.slot;
    if (met && slot) Battlefield.setAdditionalCostPaid(row.id, true, slot);
    const got = Battlefield.modalLimit(row.id);
    if (!same(got, want)) bad(met ? 'limit-met' : 'limit', `${show(got)} should be ${show({ ...want, repeat: says.repeat })}`);
    const taken = Battlefield.modesTaken(Battlefield.modesPicked(row.id), got);
    if (taken > (got.budget || got.max)) bad('too-many-on', `${taken} of ${got.budget || got.max}`);
    // (Season of Gathering's "Choose artifact or enchantment" is a mode for each.)
    if ((row.modalModeTexts || []).length !== n + (/^(?:\{P\})+ \u2014 Choose artifact or enchantment\b/m.test(text) ? 1 : 0)) bad('modes', `${(row.modalModeTexts || []).length} should be ${n}`);
  };
  judge(false, says.plain);
  if (says.met) judge(true, says.met);
  // A mode of a trigger with several, picked alone in the one row, is the same as those words fired by themselves.
  if (spell) return;
  const first = fire(false);
  if (!first.row) return;
  const modes = _severalModesText(first.t.severalText).modes;
  const board = (row, src, who) => { pickPlayers(row, who); if (row.hasXValue) Battlefield.setXValue(row.id, 2); const l = listsOf(row, who, src.id); const o = { lists: l.names, kind: l.kind }; l.lists.forEach(x => x.ids[0] && setPick(row, x.q, x.ids[0])); o.board = sides(src.id, who); return o; };
  modes.forEach((mode, m) => {
    const a = fire(false); Battlefield.setModalModeSelections(a.row.id, new Set([m])); const joint = board(a.row, a.src, 'player_0');
    SETUP = () => { Battlefield.players[0].gameState.handSize = 3; Battlefield.players[0].gameState.hasMaxSpeed = false; };
    let alone;
    try {
      const src = addAs(card, fi, false, 'player_0'), states = Battlefield.getAllFinalStates(), t = Battlefield.triggersOf(src.id, states.get(src.id).abilities).find(x => x.severalText === first.t.severalText);
      const row = Battlefield.addTriggeredAbility(src.id, t.index, mode, t.fullText, states);
      alone = board(row, src, 'player_0');
    } finally { SETUP = null; }
    if (joint.kind === 'modal') joint.kind = alone.kind;
    if (JSON.stringify(joint.board) !== JSON.stringify(alone.board)) bad('mode-differs', `mode ${m + 1}: ${firstDiff(joint.board.by[0], alone.board.by[0]) || firstDiff(joint.board.by[1], alone.board.by[1]) || short(joint.board.src) + ' <> ' + short(alone.board.src)}`);
    else if (JSON.stringify(joint.lists) !== JSON.stringify(alone.lists)) bad('mode-list-differs', `mode ${m + 1}: ${joint.kind} ${JSON.stringify(joint.lists).slice(0, 150)} <> ${alone.kind} ${JSON.stringify(alone.lists).slice(0, 150)}`);
  });
}
