/* layer-engine.mjs — Magic's layers (CR 613), rules text parser and targeting, without the site.
   Works in a browser and in Node, needs no build and no library; see README.md.

     import { createEngine } from './layer-engine.mjs';
     const mtg = await createEngine();
     const bears = mtg.add(scryfallCard);          // a card object as Scryfall's API gives it
     mtg.state(bears).power;                       // what it is now, after every layer
     mtg.layers(bears);                            // what each layer did, in order, and why

   Each engine has a board of its own. `mtg.board` is the whole of it (Battlefield, cards-battlefield.js), for all that has no shorter name here. */

// In the order index.html loads them. (Checked by tests/names.py.)
export const FILES = `data
  engine-state engine-helpers engine-stickers engine-protection engine-compute engine-bestow-mutate engine-apply engine-deps engine-layer
  cards-helpers cards-scryfall cards-types cards-permanent cards-text-utils cards-conditions cards-parser cards-parser-post cards-battlefield
  cards-copies cards-share cards-ring cards-emblems cards-analyze cards-zone-keywords cards-words cards-textbox cards-sba cards-against
  cards-chapters cards-durations cards-targeting`.split(/\s+/).map(name => name + '.js');

const NAMES = ['Battlefield', 'TypeCatalog', 'LAYERS', 'EFFECT_TYPE', 'fetchCardByName', 'searchScryfall', 'evaluatePermanent', 'parseCardEffects',
  'createPermanent', 'getTargetPickerKind', 'getTargetCandidates', 'getEquipCandidates', 'triggerIf', 'effectWords'];

async function readFile(url) {
  if (url.protocol === 'file:') return (await import('node:fs/promises')).readFile(url, 'utf8');
  const got = await fetch(url);
  if (!got.ok) throw new Error(`${url}: ${got.status}`);
  return got.text();
}

/* read(name): gives the text of one of FILES, for anywhere the files are not beside this one. */
export async function createEngine({ read = (name) => readFile(new URL(name, import.meta.url)) } = {}) {
  const texts = await Promise.all(FILES.map(read));
  const rules = new Function(`${texts.join('\n')}\nreturn { ${NAMES.join(', ')} };`)();
  const board = rules.Battlefield;
  const states = () => board.getAllFinalStates();
  const known = (id) => board.getPermById(id) || (() => { throw new Error(`Nothing on the board has the id ${id}`); })();

  return {
    ...rules,
    board,

    /* A card onto the battlefield, or cast if it is an instant or sorcery; its id. x: the value of X; face: 1 for the back;
       controller, owner: a player's id (board.players, board.addPlayer(name)). */
    add(card, { x = null, face = 0, controller = board.players[0].id, owner = controller, token = /\bToken\b/.test(card.type_line) } = {}) {
      const type = (card.card_faces && card.card_faces[face] || card).type_line || card.type_line;
      const opts = { suppressPrompt: true, faceIndex: face, xValue: x, controller, owner, isToken: token };
      return (/\b(Instant|Sorcery)\b/.test(type) ? board.addSpell(card, opts) : board.addPermanent(card, opts)).id;
    },
    remove(id) { board.removePermanent(id); },

    /* What a permanent is after every layer: name, types, subtypes, supertypes, colors, abilities, power, toughness, controller, … */
    state(id) { known(id); return states().get(id); },

    /* What changed it, layer by layer in the order it happened: [{ layer: '7c', name, rule: '613.4c', effects: [{ from, sourceId, timestamp, words,
       changes }], dependencies: [{ words, why }], after }]. words: the sentence of the card that does it; changes: what it did, in words;
       dependencies: where CR 613.8 and not the timestamps decided the order of this layer; after: the permanent as this layer leaves it. */
    layers(id) {
      known(id);
      const all = states(), was = board.inspectedId;
      board.inspectedId = id;
      try {
        return board.evaluate().layers.map(l => ({
          layer: l.id, name: l.name, rule: l.cr, after: l.stateAfter,
          dependencies: l.orderLog.filter(line => l.orderLogReasons[line]).map(line => ({ words: line, why: l.orderLogReasons[line] })),
          effects: l.applicationLog.filter(a => a.changes.length).map(a =>
            ({ from: a.source, sourceId: a.sourceId, timestamp: a.timestamp, words: rules.effectWords(a.effect, all) || a.reason, changes: a.changes })),
        })).filter(l => l.effects.length);
      } finally { board.inspectedId = was; }
    },

    /* What it can do now: [{ trigger, index, text, modes }]. */
    abilities(id) {
      const lines = (this.state(id) || {}).abilities || [];
      const row = (trigger) => (a) => ({ trigger, index: a.index, text: a.fullText, modes: a.options || [] });
      return [...board.triggersOf(id, lines).map(row(true)), ...board.extractActivatedAbilities(lines).map(row(false))];
    },

    /* Fires one of them; the id of its row, to give targets to, or null if its "if …" is not true. mode: which of its modes. */
    fire(id, { trigger, index }, { mode } = {}) {
      const was = states(), lines = this.state(id).abilities;
      const a = (trigger ? board.triggersOf(id, lines) : board.extractActivatedAbilities(lines)).find(q => q.index === index);
      if (!a || (trigger && (rules.triggerIf(id, a.fullText, was) || {}).holds === false)) return null;
      const made = board.fire(id, a, trigger, mode == null ? a.severalText || a.effectText : a.options[mode], was);
      return made ? made.id : null;
    },

    /* The permanents that a spell, a fired ability or an Aura may target: [id, …], a list for each target it has. */
    targets(id) {
      const q = rules.getTargetPickerKind(id, states().get(id)), ids = (more) => (rules.getTargetCandidates(id, { kind: q.kind, ...more }).candidates || []).map(c => c.id);
      if (q.kind === 'none') return [];
      return q.kind === 'slotted' ? Array.from({ length: q.slots }, (_, slot) => ids({ slot })) : [ids(q.kind === 'multi' ? { slotIndex: 0 } : {})];
    },

    /* Gives it a target (nth: which, from 0). */
    target(id, targetId, nth = 0) {
      const { kind } = rules.getTargetPickerKind(id, states().get(id));
      if (kind === 'slotted') board.setSlottedTarget(id, nth, targetId);
      else if (kind === 'multi') board.setMultiTarget(id, nth, targetId);
      else board.setTarget(id, targetId);
    },
    equip(id, targetId, index = 0) { board.applyEquipAttachment(id, index, targetId); },
    counters(id, kind, n = 1) { board.addCounter(id, kind, n); },

    /* The board as plain data, and back. */
    save: () => JSON.parse(JSON.stringify(board.serialize())),
    load: (data) => board.restore(data),
  };
}
