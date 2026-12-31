/* layer-engine.mjs used as another project would (tests/run.py runs this in jsc -m; no page, no network). Prints OK or throws. */
import { createEngine, FILES } from '../layer-engine.mjs';

const card = (name, type_line, oracle_text = '', pt = [], more = {}) => ({ name, type_line, oracle_text, power: pt[0], toughness: pt[1], colors: [], mana_cost: '', cmc: 0, ...more });
const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); };
const pt = (mtg, id) => [mtg.state(id).power, mtg.state(id).toughness];

const read = (name) => readFile(name);
const mtg = await createEngine({ read });
const bears = mtg.add(card('Grizzly Bears', 'Creature — Bear', '', ['2', '2'], { colors: ['G'], mana_cost: '{1}{G}', cmc: 2 }));
const anthem = mtg.add(card('Glorious Anthem', 'Enchantment', 'Creatures you control get +1/+1.'));
is('an anthem', pt(mtg, bears), [3, 3]);
mtg.counters(bears, '+1/+1', 2);
is('counters', pt(mtg, bears), [5, 5]);

const club = mtg.add(card('Bonesplitter', 'Artifact — Equipment', 'Equipped creature gets +2/+0.\nEquip {1}'));
mtg.equip(club, bears);
is('an Equipment', pt(mtg, bears), [7, 5]);

const growth = mtg.add(card('Giant Growth', 'Instant', 'Target creature gets +3/+3 until end of turn.'));
is('whom a spell may target', mtg.targets(growth), [[bears]]);
mtg.target(growth, bears);
is('a spell', pt(mtg, bears), [10, 8]);

const entity = mtg.add(card('Fire-Breather', 'Creature — Dragon', 'Flying\n{R}: This creature gets +1/+0 until end of turn.', ['4', '4']));
const [pump] = mtg.abilities(entity);
is('an ability', [pump.trigger, pump.text], [false, '{R}: This creature gets +1/+0 until end of turn.']);
mtg.fire(entity, pump);
is('a fired ability', pt(mtg, entity), [6, 5]);

// The layers of one permanent, and a board of its own for each engine.
const layers = mtg.layers(bears);
is('the layers', layers.map(l => [l.layer, l.rule]), [['7c', '613.4c']]);
is('what they say', layers[0].effects.map(e => [e.from, e.words]), [['Glorious Anthem', 'Creatures you control get +1/+1.'], ['Grizzly Bears', '2x +1/+1 counters'], ['Bonesplitter', 'Equipped creature gets +2/+0.'],
  ['Giant Growth', 'Target creature gets +3/+3 until end of turn.']]);
const other = await createEngine({ read });
is('another board', other.board.permanents.length, 0);
other.load(mtg.save());
const byName = (m) => m.board.permanents.filter(p => !p.isManualEffect).map(p => [p.name, m.state(p.id).power, m.state(p.id).toughness]).sort();
is('a saved board', byName(other), byName(mtg));

// CR 613.8: Blood Moon makes Urborg a Mountain before Urborg can say anything, whichever came first.
const moon = await createEngine({ read });
const urborg = moon.add(card('Urborg, Tomb of Yawgmoth', 'Legendary Land', 'Each land is a Swamp in addition to its other land types.'));
moon.add(card('Blood Moon', 'Enchantment', 'Nonbasic lands are Mountains.'));
is('a dependency', [...moon.state(urborg).subtypes], ['Mountain']);
is('why', moon.layers(urborg).flatMap(l => l.dependencies).map(d => /depends on/i.test(d.words) && d.why.length > 20), [true]);
print('OK ' + FILES.length);
