# Layer Inspector

How Magic: The Gathering's continuous effects add up: the layers (CR 613), dependencies (CR 613.8), timestamps, copies, text changes, counters
and what may be targeted, read from the cards' own Oracle text. Try it at [mtglayerinspector.com](https://mtglayerinspector.com).

Plain JavaScript: no build step, no framework, no library.

## Use the rules in your own project

`layer-engine.mjs` gives you everything but the site. Copy it with `data.js` and the `engine-*.js` and `cards-*.js` files beside it, in a browser or
in Node 18 or later:

```js
import { createEngine } from './layer-engine.mjs';

const mtg = await createEngine();
const card = async (name) => (await fetch('https://api.scryfall.com/cards/named?exact=' + encodeURIComponent(name))).json();

const urborg = mtg.add(await card('Urborg, Tomb of Yawgmoth'));
mtg.add(await card('Blood Moon'));

mtg.state(urborg).subtypes;   // Set { 'Mountain' }
mtg.layers(urborg);           // what each layer did, whose sentence did it, and why Blood Moon applies first
```

A card is an object as [Scryfall's API](https://scryfall.com/docs/api) gives it; `name`, `type_line`, `oracle_text`, `mana_cost`, `cmc`, `colors`,
`power` and `toughness` are enough, so your own card data does as well.

| Call | What it does |
|---|---|
| `add(card, { x, face, controller, owner, token })` | Puts a permanent on the battlefield, or casts an instant or sorcery. Gives its id |
| `state(id)` | What it is after every layer: `name`, `types`, `subtypes`, `supertypes`, `colors`, `abilities`, `power`, `toughness`, `controller`, … |
| `layers(id)` | Each layer that changed it: the effects in the order they applied, the card's sentence behind each, dependencies and their reasons |
| `abilities(id)`, `fire(id, ability, { mode })` | The abilities it can use now, and using one. Gives the id of the ability |
| `targets(id)`, `target(id, targetId, nth)` | What a spell, ability or Aura may target (hexproof, protection and the like counted in), and choosing it |
| `equip(id, targetId)`, `counters(id, kind, n)`, `remove(id)` | Attaching an Equipment, putting on counters, taking something off the board |
| `save()`, `load(data)` | The board as plain data, and back |
| `board` | The whole board (`Battlefield` in `cards-battlefield.js`): players, zones, choices, phasing, mutate, and the rest |

Each engine has a board of its own, and nothing is put in the global scope.

It works out what permanents *are*. It is no game: there is no stack or priority, no damage, and no mana. What a card asks for that a board does not
show ("if you cast it from your hand") is a yes or no question on it (`board.questionsOf(id)`).

## How it is put together

| Files | What they do |
|---|---|
| `engine-*.js` | The layers: from permanents and effects to what everything is. `engine-layer.js` is the way in |
| `cards-*.js` | From Oracle text to effects (`cards-parser.js`), the board (`cards-battlefield.js`), targets (`cards-targeting.js`) |
| `data.js` | Subtypes, the layers, the kinds of effect |
| `ui-*.js`, `index.html`, `styles.css` | The site |

`python3 tests/run.py` checks some 2,000 boards against the rules. It needs Python 3 and Node, or a Mac, which has its own JavaScript engine.

## License

The code is under the [MIT License](LICENSE): use it, change it and share it, as long as the notice stays with it.

The license covers the code only. Card text and symbols, also those in `tests/`, are © Wizards of the Coast. This is unofficial fan content, not approved or endorsed by Wizards.
