/* A copy offers the pickers of the card it copies, and does the same with them (tests/copies.py).
   Usage:  <engine> tests/copies.js -- <scripts.json> <cards.json>
   For each card: it and a Copy Enchantment copying it are on a two-player board. Both must show the same picker, list and inputs;
   the first pick must do the same to the permanent picked; the copy's pick must survive a save;
   and once it is no copy, nothing of the card may be left on it.
   It must list the abilities of the card, those of its text and those of its land types alike. Then the doors of a Room (roomChecks), its lines under a condition (conditionChecks) and its choices and levels (faceChecks), for each card that has any. Findings: "@@F " + JSON [code, card, detail]. */
var _args;
if (typeof load === 'function' && typeof readFile === 'function') _args = Array.prototype.slice.call(arguments);
else {
  const fs = require('fs'), vm = require('vm');
  globalThis.readFile = (p) => fs.readFileSync(p, 'utf8');
  globalThis.load = (p) => vm.runInThisContext(fs.readFileSync(p, 'utf8'), { filename: p });
  globalThis.print = (...a) => console.log(...a);
  _args = process.argv.slice(2).filter(a => a !== '--');
}
(function main() {
  for (const f of JSON.parse(readFile(_args[0]))) load(f);
  const catalog = JSON.parse(readFile('tests/type-catalog.json'));
  for (const k of Object.keys(catalog)) TypeCatalog[k] = new Set([...(TypeCatalog[k] || []), ...catalog[k]]);
  TypeCatalog.loaded = true;
  globalThis.prompt = () => null;
  const { base, cards } = JSON.parse(readFile(_args[1]));
  const states = () => { Battlefield._invalidate(); return Battlefield.getAllFinalStates(); };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  // (A permanent added is the active player's, whatever the options say.)
  const add = (card, who) => {
    const active = Battlefield.activePlayerId;
    Battlefield.activePlayerId = who;
    try { return Battlefield.addPermanent(clone(card), { suppressPrompt: true, controller: who, owner: who }); } finally { Battlefield.activePlayerId = active; }
  };
  const copy = (id, card, of) => {
    const eff = Battlefield.effects.find(e => e.sourceId === id && e.type === EFFECT_TYPE.COPY);
    if (of) eff.params._copyTargetPermId = of; else delete eff.params._copyTargetPermId;
    Battlefield.setCopySource(id, card);
  };
  // (A copy keeps the short name its text is printed with: "Zurgo has indestructible", "Dr. Crusher". Any words of its name are the card.)
  const plainText = (card, t) => {
    const words = card.name.split(' // ')[0].split(/[\s,]+/).filter(w => /^[\p{Lu}]/u.test(w)).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const named = new RegExp('(?:(?:this card|(?<![\\w-])(?:' + (words.join('|') || '(?!)') + ')(?![\\w-]))\\s?)+', 'gi');
    return String(t).split(card.name).join('this card').replace(named, 'this card ').replace(/\bthis card & this card\b/gi, 'this card').replace(/\s+/g, ' ').replace(/ (?=[',.:;])/g, '').trim().toLowerCase();
  };
  const pickers = (id) => {
    const p = Battlefield.getPermById(id), k = getTargetPickerKind(id, states().get(id)), i = k.info;
    return { kind: k.kind, slots: k.slots, max: k.maxTargets, equip: !!i.hasEquipSource, text: !!i.hasText, exchange: !!i.hasExchangeControl, number: !!i.hasCDA,
      player: p._targetsChosenPlayer ? 'player' : p._targetsOpponentPlayer ? 'opponent' : p._isEnchantPlayer ? 'enchanted' : '', ref: !!p._refPick };
  };
  /* The card's "choose …" boxes and its Class, leveler or station lines, on a permanent that entered as a copy of it (Copy Enchantment)
     and on one that became a copy later (Mirage Mirror's ability). What each must ask is read here from the card's own words. */
  const PICK = [{ chosenCreatureType: 'Bear', chosenCardName: 'Grizzly Bears', chosenColor: 'Green', chosenLandType: 'Forest', chosenCardType: 'creature', chosenAbilities: 'first strike and vigilance', chosenParity: 'odd' },
    { chosenCreatureType: 'Elf', chosenCardName: 'Hill Giant', chosenColor: 'Blue', chosenLandType: 'Island', chosenCardType: 'artifact', chosenAbilities: 'vigilance and lifelink', chosenParity: 'even' }];
  // (A side is the card's own first or second word; the player is the second or third, so an opponent whatever the card says.)
  const optionOf = (o, n) => o.kind === 'players' ? Battlefield.players.map((pl, i) => `${pl.id}:${o.words[(i + n) % 2]}`).join(',') : _optionWords(o)[n];
  const pickOf = (p, v, n) => v === 'chosenOption' ? optionOf(p.optionChoice, n) : v === 'chosenSide' ? p._sideData.words[n] : v === 'chosenPlayerId' ? Battlefield.players[n + 1].id : v === 'chosenForm' ? (p.formChoices[n] || p.formChoices[0]).words : PICK[n][v];
  const FACE = ['_classLevelThresholds', '_levelerData', '_spacecraftData'], LEFT = [...FACE, '_sideData'];
  const RE = { chosenCreatureType: /chooses? (?:a creature card name and )?a (?:\w+ )?creature type/i, chosenCardName: /choose (?:an?|any) (?:[\w-]+,? )*card name/i, chosenColor: /choose (?:a|one or more) (?:\w+ )?colors?/i,
    chosenLandType: /choose a (?:\w+ )*land type/i, chosenCardType: /choose a (?:\w+ )?card type/i, chosenAbilities: /choose (?:two|three) abilities/i,
    chosenSide: /^As [^,]*, choose [\w ]+ or [\w ]+\.?$/i, chosenParity: /choose odd or even/i, chosenPlayerId: /choose (?:a color and )?(?:a player|an opponent)\b(?! at random)/i,
    chosenForm: /it becomes your choice of|^as [^,]*\benters, flip a coin\b/i,
    chosenOption: /choose (?:a number\b(?! at random)|2, 3, or 4|a planeswalker type|two basic land types)|each player chooses war or peace/i };
  let faces = 0;
  function faceChecks(card) {
    const out = (code, detail) => print('@@F ' + JSON.stringify([code, card.name, detail || '']));
    // (A copy keeps the short name its text is printed with: "As Saskia enters".)
    const own = card.name.split(' // ')[0], short = own.split(/, | (?:the|of) /)[0];
    let p1, witnesses;
    const board = () => {
      Battlefield.clear(); Battlefield.exile = [];
      while (Battlefield.players.length < 3) Battlefield.addPlayer('Opponent ' + Battlefield.players.length);
      const pl = Battlefield.players.map(p => p.id);
      p1 = pl[0];
      witnesses = ['Grizzly Bears', 'Llanowar Elves', 'Hill Giant'].flatMap(n => pl.map(p => add(base[n], p).id));
      // Each player has another number of creatures, cards in hand and cards in the graveyard, and is attacked, so it shows who was chosen.
      witnesses.push(add(base['Grizzly Bears'], pl[2]).id);
      pl.forEach((id, i) => {
        Battlefield.setActivePlayer(id);
        Battlefield.updateGameState('handSize', i + 1);
        Battlefield.getPlayer(id).graveyard = Array.from({ length: i + 2 }, () => clone(base['Hill Giant']));
      });
      Battlefield.setActivePlayer(p1);
      for (const [w, at] of [[0, 1], [3, 2]]) { Battlefield.toggleAttacking(witnesses[w]); Battlefield.setAttackingPlayer(witnesses[w], pl[at]); }
    };
    // (What a card was cast as, prototype, is copied with it and never asked of a copy.)
    const asked = (p) => FACE_CHOICE_KEYS.filter(([needs]) => p[needs] && !(needs === 'needsChosenForm' && p.formChoices[0].cast)).map(([, value]) => value);
    const values = (p) => JSON.stringify(asked(p).map(v => [v, p[v] || null]));
    const levelled = (p) => FACE.find(k => p[k]);
    const choose = (p, n) => { for (const v of asked(p)) Battlefield['set' + v[0].toUpperCase() + v.slice(1).replace(/Id$/, '')](p.id, pickOf(p, v, n)); };
    const level = (p, n) => {
      if (p._classLevelThresholds) Battlefield.setClassLevel(p.id, n + 1);
      else if (p._levelerData || p._spacecraftData) {
        const kind = p._levelerData ? 'level' : 'charge', want = [0, 6, 20][n], have = (p.counters || {})[kind] || 0;
        if (want > have) Battlefield.addCounter(p.id, kind, want - have); else if (have > want) Battlefield.removeCounter(p.id, kind, have - want);
      }
    };
    // (Protection from a choice not made is left out: the real card shows it until it is, a copy that will never make it does not.)
    const see = (ids) => {
      const m = states();
      return ids.map(id => {
        const s = m.get(id), text = (t) => String(t).replace(/\s*\([^)]*\)/g, '').split(own).join('this card').split(short).join('this card').toLowerCase();
        return JSON.stringify([s.types, s.subtypes, s.power, s.toughness, s.colors, s.abilities.map(text).filter(t => t && !/^(?:protection|hexproof) from (?:each mana value of )?the chosen\b/.test(t)), (s.traits || []).map(text).sort()]);
      }).join('\n');
    };
    const differ = (code, what, a, b) => {
      if (a === b) return;
      const x = a.split('\n'), y = b.split('\n'), i = x.findIndex((l, j) => l !== y[j]);
      out(code, `${what}: ${x[i]} -> ${y[i]}`);
    };
    board();
    const first = add(card, p1);
    if (!first || first.isManualEffect) return;
    // It must ask for a side, a quality or a player when its own words do ("As this enters, choose …").
    const plain = String(Battlefield.copiableCardOf(first.id).oracle_text || '').replace(/ ?\([^)]*\)/g, ''), as = plain.split(/\n|(?<=\.)\s/).filter(s => /^As .*\benters\b/.test(s));
    const bullets = (s) => s.replace(/^.*, choose |\.$/g, '').split(' or ').every(w => plain.includes('\u2022 ' + w + ' \u2014'));
    for (const v of ['chosenSide', 'chosenParity', 'chosenPlayerId', 'chosenForm', 'chosenCardName', 'chosenCreatureType', 'chosenLandType', 'chosenOption']) {
      // (Shapeshifter's number is typed on its row. Null Chamber's two names stop spells and lands from being played, and Booby Trap's
      // is a card drawn: neither is on the board.)
      if (/\blast chosen number\b|\beach choose a card name\b|\ban opponent and a card name\b/i.test(plain)) continue;
      if (as.some(s => RE[v].test(s) && (v !== 'chosenSide' || bullets(s))) && !asked(first).includes(v)) out('choice', 'the card itself does not ask for ' + v);
    }
    if (!asked(first).length && !levelled(first)) return;
    faces++;
    const all = asked(first), rounds = levelled(first) ? [0, 1, 2] : [0];
    // What the real card does, with nothing chosen and with the first picks, at each level.
    const real = {};
    for (const pick of [null, 0]) for (const n of rounds) {
      board();
      const p = add(card, p1);
      level(p, n);
      if (pick !== null) choose(p, pick);
      real[pick + '/' + n] = see([p.id, ...witnesses]);
    }
    const text = String(Battlefield.copiableCardOf(add(card, p1).id).oracle_text || '').split(own).join('this card');
    const sentences = text.replace(/\([^)]*\)/g, '').split(/\n|(?<=\.)\s/);
    // (A color an activated ability chooses is asked for as it is fired: Chromatic Armor.)
    const kinds = (keep) => all.filter(v => sentences.some(s => RE[v].test(s) && keep(s) && !(v === 'chosenColor' && /^(?:\{[^}]+\})+:/.test(s)))).sort().join();
    const never = (s) => /additional cost to cast|before the game begins|^as this \w+ transforms\b/i.test(s.trim()), enters = (s) => /^(?:as|when) [^,]*\benters\b/i.test(s.trim());
    // It enters as the copy, then becomes one later.
    for (const later of [false, true]) {
      const how = later ? 'became a copy' : 'entered as a copy';
      const make = (keep) => {
        const orig = add(card, p1), c = add(base[later ? 'Mirage Mirror' : 'Copy Enchantment'], p1);
        let by = c;
        if (later) {
          const ab = Battlefield.extractActivatedAbilities(c.printedAbilities)[0];
          by = Battlefield.addActivatedAbility(c.id, ab.index, ab.effectText, ab.fullText, states());
        }
        copy(by.id, clone(Battlefield.copiableCardOf(orig.id)), keep ? orig.id : null);
        if (!keep) Battlefield.removePermanent(orig.id);
        return { orig, c, by };
      };
      const want = kinds(s => !never(s) && !(later && enters(s)));
      for (const pick of [null, 0]) for (const n of rounds) {
        board();
        const { c } = make(false);
        if (pick === null && !n) {
          if (asked(c).sort().join() !== want) out('choice', `${how}: asks for "${asked(c).join()}", not "${want}"`);
          if (!!Battlefield.copyChoiceNote(c.id) !== (want !== all.slice().sort().join())) out('choice', `${how}: its row says "${Battlefield.copyChoiceNote(c.id)}"`);
        }
        if (levelled(c) !== levelled(first)) { out('level', how + ': no level of its own'); break; }
        level(c, n);
        if (pick !== null) choose(c, pick);
        // (With only some of the choices to make, the real card has no such board.)
        if (pick !== null && want !== all.slice().sort().join()) continue;
        differ(pick === null ? 'level' : 'chosen', `${how}, ${pick === null ? 'nothing chosen' : 'chosen'}, level ${n}`, real[pick + '/' + n], see([c.id, ...witnesses]));
      }
      // Beside the original, each with its own; saved, reopened and undone; then no copy any more.
      board();
      const { orig, c, by } = make(true), last = rounds.length - 1;
      choose(orig, 1); level(orig, Math.min(1, last));
      const its = values(orig) + orig.classLevel + JSON.stringify(orig.counters);
      choose(c, 0); level(c, last);
      const check = (what) => { if (values(orig) + orig.classLevel + JSON.stringify(orig.counters) !== its) out('original', `${how}, ${what}: ${its} -> ${values(orig)}${orig.classLevel}`); };
      check('the copy has chosen');
      const mine = values(c) + (c._classLevelThresholds ? c.classLevel || 1 : ''), shown = see([orig.id, c.id, ...witnesses]), note = Battlefield.copyChoiceNote(c.id);
      const stamps = [orig, c, by].map(p => p.timestamp), at = [orig.id, c.id, ...witnesses].map(id => Battlefield.getPermById(id).timestamp);
      const saved = clone(Battlefield.serialize());
      Battlefield.restore(clone(saved));
      const find = (t, fired) => Battlefield.permanents.find(p => p.timestamp === t && !!p.isManualEffect === !!fired);
      const c2 = find(stamps[1]), by2 = later ? find(stamps[2], true) : c2;
      differ('restore', how, shown, see(at.map(t => find(t).id)));
      if (values(c2) + (c2._classLevelThresholds ? c2.classLevel || 1 : '') !== mine) out('restore', `${how}: ${mine} -> ${values(c2)}${c2.classLevel}`);
      if (Battlefield.copyChoiceNote(c2.id) !== note) out('restore', `${how}: its row says "${Battlefield.copyChoiceNote(c2.id)}"`);
      // (Saved again it must be the same board: nothing is lost or added by the second save.)
      const again = JSON.stringify(Battlefield.serialize().perms.map(p => [p.copyChoices && p.copyChoices.map(x => x.values), p.classLevel, ...FACE_CHOICE_KEYS.map(([, v]) => p[v])]));
      const once = JSON.stringify(saved.perms.map(p => [p.copyChoices && p.copyChoices.map(x => x.values), p.classLevel, ...FACE_CHOICE_KEYS.map(([, v]) => p[v])]));
      if (again !== once) out('restore', `${how}, saved again: ${once} -> ${again}`);
      if (later) Battlefield.removePermanent(by2.id); else copy(c2.id, null);
      const left = [...asked(c2), ...LEFT.filter(k => c2[k]), ...FACE_CHOICE_KEYS.map(([, v]) => v).filter(v => c2[v])];
      if (left.length) out('leftover', `${how}: ${left.join()}`);
      if (Battlefield.copyChoiceNote(c2.id)) out('leftover', how + ': the note on its row');
      // (A Class level stays on a permanent that was a Class, CR 717.2b.)
      if (later && first._classLevelThresholds && (c2.classLevel || 1) !== Number(mine.slice(-1))) out('level', `${how}: level ${c2.classLevel} once it is no copy`);
    }
  }

  for (const card of cards) {
    const out = (code, detail) => print('@@F ' + JSON.stringify([code, card.name, detail || '']));
    try {
      Battlefield.clear(); Battlefield.exile = [];
      if (Battlefield.players.length < 2) Battlefield.addPlayer('Opponent');
      const [p1, p2] = Battlefield.players.map(p => p.id);
      const board = [add(base['Grizzly Bears'], p1), add(base['Llanowar Elves'], p2), add(base['Hill Giant'], p2)];
      const orig = add(card, p1);
      if (!orig || orig.isManualEffect) continue;
      const cop = add(base['Copy Enchantment'], p1);
      copy(cop.id, clone(Battlefield.copiableCardOf(orig.id)), orig.id);
      // It has the counters the card entered with: a planeswalker's loyalty (CR 707.5).
      if (JSON.stringify(orig.counters) !== JSON.stringify(cop.counters)) out('counters', JSON.stringify(orig.counters) + ' -> ' + JSON.stringify(cop.counters));
      // It lists the abilities the card lists, and offers what the card offers to activate and to fire.
      const listed = (id) => {
        const s = states().get(id), text = (t) => plainText(card, t);
        // (Two that gain each other's abilities, Nicol Bolas, Dragon-God, do so one after the other: the second gains more lines.)
        const gains = /\bhas all \w+ abilities of all other\b/.test(card.oracle_text || ''), list = (l) => { const t = l.map(text).sort(); return gains ? [...new Set(t)] : t; };
        return [['abilities', list(s.abilities)], ['activated', list(Battlefield.extractActivatedAbilities(s.abilities).map(x => x.fullText || x.effectText))],
          ['fired', list(Battlefield.triggersOf(id, s.abilities).map(x => x.effectText))]];
      };
      const lines = listed(orig.id), copied = listed(cop.id), odd = lines.findIndex(([, l], i) => JSON.stringify(l) !== JSON.stringify(copied[i][1]));
      if (odd >= 0) out('abilities', `${lines[odd][0]}: ${JSON.stringify(lines[odd][1])} -> ${JSON.stringify(copied[odd][1])}`);
      const a = pickers(orig.id), b = pickers(cop.id);
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        // (A card that enters as a copy makes that choice as it enters: its copy has none left to make, CR 707.5.)
        if (!Battlefield.effects.some(e => e.sourceId === orig.id && e.type === EFFECT_TYPE.COPY)) out('pickers', Object.keys(a).filter(k => a[k] !== b[k]).map(k => `${k} ${a[k]} -> ${b[k]}`).join(', '));
        continue;
      }
      const own = card.name.split(' // ')[0];
      const effect = (id) => {
        const s = states().get(id), text = (t) => String(t).split(own).join('this card');
        return JSON.stringify([s.types, s.subtypes, s.power, s.toughness, s.colors, s.abilities.map(text), (s.traits || []).map(text).sort(), s.controller, !!Battlefield.getPermById(id).phasedOut]);
      };
      const opts = a.kind === 'single' ? { kind: 'single' } : a.kind === 'multi' ? { kind: 'multi', slotIndex: 0 } : a.kind === 'slotted' ? { kind: 'slotted', slot: 0 } : null;
      if (opts) {
        const names = (id) => { const r = getTargetCandidates(id, opts); return r.blocked ? ['blocked'] : r.candidates.map(c => c.perm.id).filter(x => board.some(p => p.id === x)); };
        const la = names(orig.id), lb = names(cop.id);
        if (la.join() !== lb.join()) out('list', `${la.length} of the board's creatures -> ${lb.length}`);
        const t = la[0];
        if (t && t !== 'blocked' && lb.includes(t)) {
          const pick = (id, to) => a.kind === 'single' ? Battlefield.setTarget(id, to) : a.kind === 'multi' ? Battlefield.setMultiTarget(id, 0, to) : Battlefield.setSlottedTarget(id, 0, to);
          const lore = /\bSaga\b/.test(card.type_line);
          if (lore) Battlefield.addCounter(orig.id, 'lore', 3);
          pick(orig.id, t); const x = effect(t);
          pick(orig.id, null);
          if (lore) { Battlefield.removeCounter(orig.id, 'lore', 3); Battlefield.addCounter(cop.id, 'lore', 3); }
          pick(cop.id, t); const y = effect(t);
          if (x !== y) out('result', x + ' -> ' + y);
          const at = board.findIndex(p => p.id === t), before = effect(t);
          const saved = clone(Battlefield.serialize()), stamp = cop.timestamp;
          Battlefield.restore(saved);
          const now = Battlefield.permanents.find(p => p.timestamp === board[at].timestamp && !p.isManualEffect);
          if (effect(now.id) !== before) out('restore', before + ' -> ' + effect(now.id));
          const back = Battlefield.permanents.find(p => p.timestamp === stamp && !p.isManualEffect);
          copy(back.id, null);
          if (Battlefield.effects.some(e => e.sourceId === back.id && e.type !== EFFECT_TYPE.COPY && !e._isCounterEffect)) out('leftover', 'effects');
          if (pickers(back.id).kind !== 'none' || Object.keys(back).some(k => _isCopyFlag(k) && back[k])) out('leftover', 'pickers');
        }
      } else {
        copy(cop.id, null);
        const left = Object.keys(cop).filter(k => _isCopyFlag(k) && cop[k]);
        if (left.length || Battlefield.effects.some(e => e.sourceId === cop.id && e.type !== EFFECT_TYPE.COPY && !e._isCounterEffect)) out('leftover', left.join() || 'effects');
      }
    } catch (e) { out('crash', String(e) + ' ' + String((e && e.stack) || '').split('\n').slice(0, 2).join(' ')); }
  }
  /* The card's lines under a condition ("As long as …", "During your turn, …"): which there are, whether each is met, what the card and the
     permanents around it are, on your turn and not, on the card and on both kinds of copy, and again once saved and reopened; then the
     permanent's own lines when it is no copy. A copy that enters has a planeswalker's loyalty without help, one that becomes one has none. */
  let conditional = 0;
  function conditionChecks(card) {
    const out = (code, detail) => print('@@F ' + JSON.stringify([code, card.name, detail || '']));
    const text = (t) => plainText(card, _stripReminderText(String(t)));
    const look = (ids) => ids.map((id, n) => {
      const s = states().get(id), p = Battlefield.getPermById(id), f = evaluatePermanent(p, Battlefield.permanents, Battlefield.effects, id).final;
      const lines = n ? [] : [...f.conditionalAbilityIndices || []].filter(i => i < f.allPrintedAbilities.length).map(i => [text(f.allPrintedAbilities[i]), f.conditionalAbilitiesMet.has(i)]);
      // (Not the lines the parser writes for "The same is true for …": the inspector shows none. A line dimmed is not among the abilities as well.)
      return JSON.stringify([lines, s.types, s.subtypes, s.power, s.toughness, s.colors, s.abilities.map(text).filter(Boolean), (s.traits || []).map(text).sort()]);
    }).join('\n');
    const [p1, p2] = Battlefield.players.map(p => p.id);
    const board = () => {
      Battlefield.clear(); Battlefield.exile = [];
      // (The Copy Enchantment copies nothing. A board without any effect is shown as printed, not evaluated: getAllFinalStates.)
      return [add(base['Grizzly Bears'], p1), add(base['Llanowar Elves'], p2), add(base['Hill Giant'], p2), add(base['Copy Enchantment'], p2)].map(p => p.id);
    };
    const turn = (mine) => Battlefield.updateGameState('isYourTurn', mine);
    board();
    // (A Room, and a copy of one, with both doors open: roomChecks has the others.)
    const open = (id) => { const room = Battlefield.roomOf(id); if (room) room.faces.forEach((_, i) => { if (room.locked[i]) Battlefield.toggleRoomLock(id, i); }); };
    const first = add(card, p1);
    if (first && !first.isManualEffect) open(first.id);
    if (!first || first.isManualEffect || !first._conditionalAbilityIndices || !first._conditionalAbilityIndices.size) return;
    conditional++;
    for (const later of [false, true]) {
      const how = later ? 'became a copy' : 'entered as a copy', real = {};
      let ids = board();
      const o = add(card, p1);
      open(o.id);
      if (later && o.counters.loyalty) Battlefield.removeCounter(o.id, 'loyalty', o.counters.loyalty);
      for (const mine of [true, false]) { turn(mine); real[mine] = look([o.id, ...ids]); }
      ids = board(); turn(true);
      const src = add(card, p1), c = add(base[later ? 'Mirage Mirror' : 'Copy Enchantment'], p1), it = clone(Battlefield.copiableCardOf(src.id));
      Battlefield.removePermanent(src.id);
      const before = look([c.id]);
      let by = c;
      if (later) {
        const ab = Battlefield.extractActivatedAbilities(c.printedAbilities)[0];
        by = Battlefield.addActivatedAbility(c.id, ab.index, ab.effectText, ab.fullText, states());
      }
      copy(by.id, it, null);
      open(c.id);
      const same = (what, now) => {
        for (const mine of [true, false]) {
          turn(mine);
          const x = real[mine].split('\n'), y = look(now).split('\n'), i = x.findIndex((l, j) => l !== y[j]);
          if (i >= 0) { out('condition', `${how}${what}, ${mine ? 'your' : "the opponent's"} turn: ${x[i]} -> ${y[i]}`); return; }
        }
      };
      same('', [c.id, ...ids]);
      const stamps = [c.id, ...ids].map(id => Battlefield.getPermById(id).timestamp), byStamp = by.timestamp;
      Battlefield.restore(clone(Battlefield.serialize()));
      const find = (t, fired) => Battlefield.permanents.find(p => p.timestamp === t && !!p.isManualEffect === !!fired).id;
      same(', reopened', stamps.map(t => find(t)));
      const c2 = find(stamps[0]);
      if (later) Battlefield.removePermanent(find(byStamp, true)); else copy(c2, null);
      turn(true);
      if (look([c2]) !== before) out('leftover', `${how}: ${before} -> ${look([c2])}`);
    }
  }

  /* A Room (CR 709.5): a copy of it has both doors locked whatever the original has open, then does what the Room does with the same doors
     open; the doors survive a save; a copy of the copy is locked again; and a permanent that entered as the copy has none left after. */
  let rooms = 0;
  function roomChecks(card) {
    const out = (code, detail) => print('@@F ' + JSON.stringify([code, card.name, detail || '']));
    const [p1, p2] = Battlefield.players.map(p => p.id);
    const board = () => {
      Battlefield.clear(); Battlefield.exile = [];
      // (The Copy Enchantment copies nothing: a board without any effect is shown as printed, not evaluated.)
      return [add(base['Grizzly Bears'], p1), add(base['Llanowar Elves'], p2), add(base['Hill Giant'], p1), add(base['Copy Enchantment'], p2)].map(p => p.id);
    };
    const look = (ids) => ids.map(id => { const s = states().get(id); return JSON.stringify([s.name, s.manaCost, s.manaValue, s.types, s.subtypes, s.power, s.toughness, s.colors, s.abilities, (s.traits || []).slice().sort()]); }).join('\n');
    const doors = (id, want) => want.forEach((locked, i) => { if (Battlefield.roomOf(id).locked[i] !== locked) Battlefield.toggleRoomLock(id, i); });
    board();
    const first = add(card, p1);
    if (!first || !first.isRoom) return;
    rooms++;
    const faces = card.card_faces, plain = (t) => _stripReminderText(t).split('\n').map(l => l.trim()).filter(Boolean).length;
    for (const want of [[true, true], [false, true], [true, false], [false, false]]) {
      const open = faces.filter((_, i) => !want[i]), at = JSON.stringify(want);
      let ids = board();
      const r = add(card, p1);
      doors(r.id, want);
      const real = look([r.id, ...ids]), s = states().get(r.id);
      // What the card's own halves say.
      if (s.name !== open.map(f => f.name).join(' // ') || s.manaCost !== open.map(f => f.mana_cost).join(' // ')) out('room', `${at}: ${s.name} ${s.manaCost}`);
      if (Battlefield.effects.filter(e => e.sourceId === r.id).length && !open.length) out('room', at + ': locked, with effects');
      if ((s.allPrintedAbilities || s.abilities).length < open.reduce((n, f) => n + plain(f.oracle_text), 0)) out('room', `${at}: ${JSON.stringify(s.abilities)}`);
      for (const later of [false, true]) {
        const how = `${later ? 'became a copy' : 'entered as a copy'}, ${at}`;
        ids = board();
        const src = add(card, p1), c = add(base[later ? 'Mirage Mirror' : 'Copy Enchantment'], p1);
        doors(src.id, [false, false]);
        let by = c;
        if (later) {
          const ab = Battlefield.extractActivatedAbilities(c.printedAbilities)[0];
          by = Battlefield.addActivatedAbility(c.id, ab.index, ab.effectText, ab.fullText, states());
        }
        copy(by.id, clone(Battlefield.copiableCardOf(src.id)), src.id);
        if (!Battlefield.roomOf(c.id)) { out('room', how + ': no doors'); continue; }
        if (Battlefield.roomOf(c.id).locked.some(l => !l)) out('room', how + ': a door is open from the start');
        doors(src.id, [true, true]);
        doors(c.id, want);
        const same = (code, x, y) => { if (x !== y) { const p = x.split('\n'), q = y.split('\n'), i = p.findIndex((l, j) => l !== q[j]); out(code, `${how}: ${p[i]} -> ${q[i]}`); } };
        same('room', real, look([c.id, ...ids]));
        const d = add(base['Copy Enchantment'], p1);
        copy(d.id, clone(Battlefield.copiableCardOf(c.id)), c.id);
        if (!Battlefield.roomOf(d.id) || Battlefield.roomOf(d.id).locked.some(l => !l)) out('room', how + ': a copy of the copy is not locked');
        Battlefield.removePermanent(d.id);
        const stamps = [c.id, ...ids].map(id => Battlefield.getPermById(id).timestamp), byStamp = by.timestamp;
        Battlefield.restore(clone(Battlefield.serialize()));
        const find = (t, fired) => Battlefield.permanents.find(p => p.timestamp === t && !!p.isManualEffect === !!fired).id;
        same('restore', real, look(stamps.map(t => find(t))));
        const c2 = find(stamps[0]);
        if (later) Battlefield.removePermanent(find(byStamp, true)); else copy(c2, null);
        if (Battlefield.roomOf(c2) || states().get(c2).room) out('leftover', how + ': doors');
        if (!later && Battlefield.getPermById(c2).roomLocked) out('leftover', how + ': open doors');
      }
    }
  }

  /* Face down and merged (CR 708.2a, 708.10, 731.2). A copy of a face-down permanent is a 2/2 with no name, color, mana cost or text, and stays
     so when the copied one is turned up; a copy turned face down is a 2/2 too, and the copy again once it is up. A merged permanent is turned
     over and phases as one, and is what it was when it comes back. */
  let turned = 0;
  function faceDownChecks(card) {
    const out = (code, detail) => print('@@F ' + JSON.stringify([code, card.name, detail || '']));
    const [p1] = Battlefield.players.map(p => p.id);
    const show = (s) => JSON.stringify([s.name, s.manaCost, s.manaValue || 0, s.types, s.supertypes, s.subtypes, s.power, s.toughness, s.colors, s.abilities]);
    // (After layer 1: the card itself may give the copy something, as a lord does.)
    const first = (id) => Battlefield.getPostLayer1State(id), look = (id) => show(first(id));
    const BLANK = (ward) => JSON.stringify(['', '', 0, ['Creature'], [], [], 2, 2, [], ward ? ['Ward {2}'] : []]);
    // (Something else on the board has an effect: a board without any is shown as printed.)
    const board = () => { Battlefield.clear(); Battlefield.exile = []; add(base['Copy Enchantment'], p1); add(base['Grizzly Bears'], p1); return add(card, p1); };
    const o = board();
    if (!o || o.isManualEffect || !(card.type_line || '').includes('Creature') || o._isSpell) return;
    turned++;
    for (const mode of ['morph', 'cloak']) {
      const src = board(), want = BLANK(mode === 'cloak');
      Battlefield.setFaceDown(src.id, mode);
      const c = add(base['Copy Enchantment'], p1);
      copy(c.id, clone(Battlefield.copiableCardOf(src.id)), src.id);
      if (look(c.id) !== want) { out('face-down', `a copy of it with ${mode}: ${look(c.id)}`); continue; }
      Battlefield.setFaceDown(src.id);
      if (look(c.id) !== want) out('face-down', 'the copy changes as it is turned up: ' + look(c.id));
    }
    {
      const src = board(), c = add(base['Copy Enchantment'], p1);
      copy(c.id, clone(Battlefield.copiableCardOf(src.id)), src.id);
      const was = look(c.id);
      Battlefield.setFaceDown(c.id, 'morph');
      const s = first(c.id);
      if (s.power !== 2 || s.toughness !== 2 || s.subtypes.length || s.colors.length || s.abilities.length) out('face-down', 'a copy of it turned face down: ' + look(c.id));
      const at = c.timestamp;
      Battlefield.restore(clone(Battlefield.serialize()));
      const c2 = Battlefield.permanents.find(p => p.timestamp === at).id;
      Battlefield.setFaceDown(c2);
      if (look(c2) !== was) out('face-down', `a copy of it turned up again: ${was} -> ${look(c2)}`);
    }
    for (const place of ['top', 'under']) {
      const m = board(), under = add(base['Hill Giant'], p1);
      Battlefield.applyMutate(m.id, under.id, place);
      const both = () => show(states().get(place === 'top' ? m.id : under.id)), was = both(),   // (The card on top is the permanent.)
        perms = () => [m.id, under.id].map(id => Battlefield.getPermById(id));
      Battlefield.setFaceDown(m.id, 'morph');
      if (perms().some(p => !p.isFaceDown) || states().get(under.id).power !== 2 || states().get(under.id).abilities.length) out('merged', `${place}, turned face down: ${both()}`);
      Battlefield.setFaceDown(under.id);
      if (perms().some(p => p.isFaceDown) || both() !== was) out('merged', `${place}, turned up again: ${was} -> ${both()}`);
      Battlefield.togglePhased(under.id);
      if (perms().some(p => !p.phasedOut)) out('merged', place + ', phased out: only one of its cards did');
      Battlefield.togglePhased(m.id);
      if (perms().some(p => p.phasedOut) || both() !== was) out('merged', `${place}, phased in again: ${was} -> ${both()}`);
    }
  }

  /* What a card says after "a copy of …, except" must be so of the copy (CR 707.9), read here from the words alone: each quoted ability, color,
     size, type, name and "has …" there, "this ability", what it is not or loses, and nothing else ("Snow and" is no creature type). The card is
     made a copy of a legendary green 3/3 Bear with reach and a mana cost; a triggered or activated ability is fired first. */
  let excepted = 0;
  const COLOR_WORDS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }, CARD_TYPES = ['Artifact', 'Creature', 'Enchantment', 'Land', 'Planeswalker'], SUPER = ['Legendary', 'Snow', 'Basic'];
  const ORIGINAL = { name: 'Audit Original', layout: 'normal', type_line: 'Legendary Creature \u2014 Bear', oracle_text: 'Reach', mana_cost: '{1}{G}', cmc: 2, colors: ['G'], color_identity: ['G'], keywords: ['Reach'], power: '3', toughness: '3' };
  function exceptChecks(card, faceIndex) {
    const out = (detail) => print('@@F ' + JSON.stringify(['except', card.name, detail]));
    const face = (card.card_faces || [])[faceIndex] || card, text = (face.oracle_text || '').replace(/\s*\([^)]*\)/g, '');
    const line = text.split('\n').find(l => /\b(?:as|become|becomes) (?:a copy|copies) of [^"]*?\bexcept\b/i.test(l.replace(/"[^"]*"/g, '""')));
    if (!line || /\bcreate |\btokens? (?:that's|that are|becomes?|you control becomes)/i.test(line.split(/\bexcept\b/)[0])) return;
    const quotes = [];
    // (An "if" about the copy itself is not so here, but "it's a creature" and "that creature doesn't have …" are.)
    const said = line.slice(line.search(/\bexcept\b/) + 6).replace(/"([^"]*)"/g, (_, q) => { quotes.push(q); return '#'; }).replace(/\.\s.*$/, '').replace(/\.$/, '')
      .replace(/ if [^,]+ was \w+,.*$/, '').replace(/\bif [^,.]*?(?:,|$)/g, '').replace(/,? ?(?:and )?(?:it |she |he )?enters with [^,.]*? counters? on it/g, '');
    const [p1] = Battlefield.players.map(p => p.id);
    Battlefield.clear(); Battlefield.exile = [];
    const orig = add(ORIGINAL, p1), active = Battlefield.activePlayerId;
    Battlefield.activePlayerId = p1;
    const c = Battlefield.addPermanent(clone(card), { suppressPrompt: true, controller: p1, owner: p1, ...((card.card_faces || []).length > 1 ? { faceIndex } : {}) });
    Battlefield.activePlayerId = active;
    if (!c || c.isManualEffect) return;
    const ownColors = [...(states().get(c.id).colors || [])];
    let row = c, ability = null;
    const abs = states().get(c.id).abilities || [], about = (a) => /\b(?:copy|copies) of\b.*\bexcept\b/s.test(a.fullText) && !/^[^"]*"[^"]*\bcopy of/.test(a.fullText);
    const t = Battlefield.triggersOf(c.id, abs).find(about), act = !t && Battlefield.extractActivatedAbilities(abs).find(about);
    if (t || act) {
      ability = (t || act).fullText;
      row = t ? Battlefield.addTriggeredAbility(c.id, t.index, t.effectText, t.fullText, states()) : Battlefield.addActivatedAbility(c.id, act.index, act.effectText, act.fullText, states());
    }
    if (!row) return out('its ability cannot be fired');
    for (const n of [1, 2, 3]) if (row['additionalCostLabel' + (n > 1 ? n : '')]) Battlefield.setAdditionalCostPaid(row.id, true, n);
    const eff = Battlefield.effects.find(e => e.sourceId === row.id && e.type === EFFECT_TYPE.COPY);
    if (!eff) return;   // (a copy the site leaves to the player: not this check's)
    excepted++;
    eff.params._copyTargetPermId = orig.id;
    Battlefield.setCopySource(row.id, clone(Battlefield.copiableCardOf(orig.id)));
    Battlefield.syncCopies();
    // (A group that becomes copies, "each other creature", is seen on none of these.)
    const st = Battlefield.getPostLayer1State(c.id);
    if (st.name !== 'Audit Original' && !/\bname is\b/.test(said)) return;
    const miss = [], plain = (x) => plainText({ name: face.name }, x.replace(/\bthat's\b/g, 'that is')).replace(/\bthis (?:card|creature|artifact|permanent|enchantment|equipment|vehicle|land|he|she|it)\b|\b(?:he|she|it)\b/g, 'this'), has = st.abilities.map(plain);
    for (const q of quotes) if (!has.some(a => a === plain(q))) miss.push('"' + q + '"');
    if (/\bname is\b/.test(said) && st.name !== face.name) miss.push('its name');
    const m = said.replace(/\bname is .*?(?=,? (?:and )?(?:he|she|it)(?:'s| has| is)\b|$)/, '');
    const colors = (m.replace(/\bdoesn't copy.*$/, '').match(/\b(?:white|blue|black|red|green)\b/g) || []).map(w => COLOR_WORDS[w]);
    for (const x of colors) if (!st.colors.includes(x)) miss.push('color ' + x);
    if (colors.length && st.colors.includes('G') !== (colors.includes('G') || /in addition to (?:its|his|her) other colors/.test(m))) miss.push('its other colors');
    if (/doesn't copy that creature's color/.test(m) && st.colors.join() !== ownColors.join()) miss.push('its own color');
    const size = m.match(/\b(\d+)\/(\d+)\b/);
    if (size && (String(st.power) !== size[1] || String(st.toughness) !== size[2])) miss.push('its size');
    if (/no mana cost/.test(m) && st.manaCost) miss.push('no mana cost');
    const named = [], words = (m.match(/\b(?:'s|is|are) (?!not\b)(?:also )?(?:an? )?(?!the colou?rs?\b)[^,#]*/g) || []).join(' ').replace(/\bin addition to .*?(?=\b(?:'s|is)\b|$)/g, ' ').replace(/\b(?:and )?(?:has|have|with|loses)\b.*?(?=\b(?:'s|is) |$)/g, ' ').match(/[A-Za-z'-]+/g) || [];
    for (const w of words) {
      const W = w[0].toUpperCase() + w.slice(1);
      if (CARD_TYPES.includes(W)) { named.push(W); if (!st.types.includes(W)) miss.push('type ' + W); }
      else if (SUPER.includes(W)) { if (!st.supertypes.includes(W)) miss.push(W); }
      else if (w === W && w !== "'s") { if (!st.subtypes.includes(W)) miss.push('type ' + W); }
    }
    if (named.length && !/in addition to|\balso\b/.test(m) || /loses all other card types/.test(m)) {
      if (st.types.some(x => !named.includes(x))) miss.push('no other card type');
      if (!st.types.includes('Creature') && st.subtypes.includes('Bear')) miss.push('no creature type');
    }
    if (/(?:isn't|not|aren't) legendary/.test(m) && st.supertypes.includes('Legendary')) miss.push('not legendary');
    const extra = st.subtypes.filter(x => x !== 'Bear' && !new RegExp('\\b' + x + '\\b').test(line));
    if (extra.length && !st.abilities.some(a => /^changeling/i.test(a))) miss.push('no type ' + extra.join(', '));
    for (const x of (m.match(/\b(?:has|gains|with) [^#.]*/g) || []).join(',').replace(/\b(?:has|gains|with|and|it|he|she)\b/g, ',').split(',').map(x => x.trim())) {
      if (!x || /counter|mana cost|other abilities|^'s|in addition|^loses|isn't|name|^is\b/.test(x)) continue;
      if (/^this ability$/.test(x) ? !ability || !has.some(a => a === plain(ability)) : !has.some(a => a.split(', ').includes(x.toLowerCase()))) miss.push(x);
    }
    if (miss.length) out(`${line.slice(line.search(/\bexcept\b/))} -> the copy lacks: ${miss.join('; ')} [${st.supertypes.join(' ')} ${st.types.join(' ')} - ${st.subtypes.slice(0, 6).join(' ')} ${st.power}/${st.toughness} ${st.colors.join('')} ${st.manaCost} | ${st.abilities.join(' / ').slice(0, 160)}]`);
  }

  for (const card of cards) for (let i = 0; i < Math.max(1, (card.card_faces || []).length); i++) {
    try { exceptChecks(card, i); } catch (e) { print('@@F ' + JSON.stringify(['crash', card.name, 'except: ' + e + ' ' + String((e && e.stack) || '').split('\n').slice(0, 3).join(' ')])); }
  }
  print('@@EXCEPT ' + excepted);
  for (const card of cards) {
    try { roomChecks(card); } catch (e) { print('@@F ' + JSON.stringify(['crash', card.name, 'rooms: ' + e + ' ' + String((e && e.stack) || '').split('\n').slice(0, 3).join(' ')])); }
  }
  print('@@ROOMS ' + rooms);
  for (const card of cards) {
    try { conditionChecks(card); } catch (e) { print('@@F ' + JSON.stringify(['crash', card.name, 'conditions: ' + e + ' ' + String((e && e.stack) || '').split('\n').slice(0, 3).join(' ')])); }
  }
  print('@@CONDITIONS ' + conditional);
  for (const card of cards) {
    try { faceChecks(card); } catch (e) { print('@@F ' + JSON.stringify(['crash', card.name, 'choices: ' + e + ' ' + String((e && e.stack) || '').split('\n').slice(0, 3).join(' ')])); }
  }
  print('@@FACES ' + faces);
  for (const card of cards) {
    try { faceDownChecks(card); } catch (e) { print('@@F ' + JSON.stringify(['crash', card.name, 'face down: ' + e + ' ' + String((e && e.stack) || '').split('\n').slice(0, 3).join(' ')])); }
  }
  print('@@TURNED ' + turned);
  print('@@DONE');
})();
