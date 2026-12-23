/* A copy offers the pickers of the card it copies, and does the same with them (tests/copies.py).
   Usage:  <engine> tests/copies.js -- <scripts.json> <cards.json>
   For each card: it and a Copy Enchantment copying it are on a two-player board. Both must show the same picker, list and inputs;
   the first pick must do the same to the permanent picked; the copy's pick must survive a save;
   and once it is no copy, nothing of the card may be left on it. Findings: "@@F " + JSON [code, card, detail]. */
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
  const add = (card, who) => Battlefield.addPermanent(clone(card), { suppressPrompt: true, controller: who, owner: who });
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
  print('@@DONE');
})();
