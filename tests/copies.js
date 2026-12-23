/* A copy offers the pickers of the card it copies, and does the same with them (tests/copies.py).
   Usage:  <engine> tests/copies.js -- <scripts.json> <cards.json>
   For each card: it and a Copy Enchantment copying it are on a two-player board. Both must show the same picker, list and inputs;
   the first pick must do the same to the permanent picked; the copy's pick must survive a save;
   and once it is no copy, nothing of the card may be left on it.
   Then its choices and levels (faceChecks), for each card that has any. Findings: "@@F " + JSON [code, card, detail]. */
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
  const pickOf = (p, v, n) => v === 'chosenSide' ? p._sideData.words[n] : v === 'chosenPlayerId' ? Battlefield.players[n + 1].id : PICK[n][v];
  const FACE = ['_classLevelThresholds', '_levelerData', '_spacecraftData'], LEFT = [...FACE, '_sideData'];
  const RE = { chosenCreatureType: /choose (?:a creature card name and )?a (?:\w+ )?creature type/i, chosenCardName: /choose an? (?:[\w-]+,? )*card name/i, chosenColor: /choose (?:a|one or more) (?:\w+ )?colors?/i,
    chosenLandType: /choose a (?:\w+ )*land type/i, chosenCardType: /choose a (?:\w+ )?card type/i, chosenAbilities: /choose (?:two|three) abilities/i,
    chosenSide: /^As [^,]*, choose [\w ]+ or [\w ]+\.?$/i, chosenParity: /choose odd or even/i, chosenPlayerId: /choose (?:a player|an opponent)\b(?! at random)/i };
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
    const asked = (p) => FACE_CHOICE_KEYS.filter(([needs]) => p[needs]).map(([, value]) => value);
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
    // (A printed line under a condition is left out: a copy lists it whether or not the condition holds. So is protection from a choice
    // not made: the real card shows it until it is, a copy that will never make it does not.)
    let under = new Set();
    const see = (ids) => {
      const m = states();
      return ids.map(id => {
        const s = m.get(id), text = (t) => String(t).replace(/\s*\([^)]*\)/g, '').split(own).join('this card').split(short).join('this card').toLowerCase();
        return JSON.stringify([s.types, s.subtypes, s.power, s.toughness, s.colors, s.abilities.map(text).filter(t => t && !under.has(t) && !/^(?:protection|hexproof) from (?:each mana value of )?the chosen\b/.test(t)), (s.traits || []).map(text).sort()]);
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
    for (const v of ['chosenSide', 'chosenParity', 'chosenPlayerId']) {
      if (as.some(s => RE[v].test(s) && (v !== 'chosenSide' || bullets(s))) && !asked(first).includes(v)) out('choice', 'the card itself does not ask for ' + v);
    }
    if (!asked(first).length && !levelled(first)) return;
    faces++;
    const all = asked(first), rounds = levelled(first) ? [0, 1, 2] : [0];
    const line = (first._conditionalAbilityIndices && [...(first._conditionalAbilityIndices.keys ? first._conditionalAbilityIndices.keys() : first._conditionalAbilityIndices)]) || [];
    under = new Set(line.map(i => String(first.printedAbilities[i] || '').replace(/\s*\([^)]*\)/g, '').split(own).join('this card').toLowerCase()));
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
      // (It has the counters the card entered with: Luxior, Ignited counts its loyalty.)
      for (const [kind, n] of Object.entries(orig.counters || {})) if (n) Battlefield.addCounter(cop.id, kind, n);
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
  for (const card of cards) {
    try { faceChecks(card); } catch (e) { print('@@F ' + JSON.stringify(['crash', card.name, 'choices: ' + e + ' ' + String((e && e.stack) || '').split('\n').slice(0, 3).join(' ')])); }
  }
  print('@@FACES ' + faces);
  print('@@DONE');
})();
