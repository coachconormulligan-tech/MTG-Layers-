# Counts no reader takes

Every "for each" / "the number of" count the parser produces, read by `_computeForEachCount` on a board set up for it (`python3 tests/sweep.py --counts`; see "Count probe" in tests/sweep.js). **unread**: no reader, counted as 0 without a word. **zero**: 0 on a board where it should not be (an honest 0 the board lacks, or a wrong reader). Cards legal in no format are left out. Most-played first.

Totals: read 706, by hand 47, zero 43, unread 7

## unread (5 shapes, 5 counts)

- `<type> card revealed this way, you create a <name>/<name> <color> and <color> <name> <type> token` (1): Phabine, Boss's Confidant [trigger] "land card revealed this way, you create a 1/1 green and white Citizen creature token"
- `foretold card you own in exile` (1): Alrund, God of the Cosmos [static] "foretold card you own in exile"
- `<type> chosen before it` (1): Starlight Spectacular [trigger] "creature chosen before it"
- `name sticker on it that begins with the chosen letter` (1): _____ _____ Rocketship [trigger] "name sticker on it that begins with the chosen letter"
- `transformed <type> you control` (1): Mutagen Connoisseur [static] "transformed permanent you control"

## zero (37 shapes, 43 counts)

- `other attacking <type> that shares a <type> type with it` (1): Shared Animosity [trigger] "other attacking creature that shares a creature type with it"
- `time it has attacked this turn` (1): Moraug, Fury of Akoum [static] "time it has attacked this turn"
- `other <type> you control with the same name as that <type>` (1): Mirror Box [static] "other creature you control with the same name as that creature"
- `cards named <name> in your graveyard` (1): Ancestral Anger [spell] "cards named Ancestral Anger in your graveyard"
- `other <type> you control that shares a <type> type with it` (1): Stoneforge Masterwork [static] "other creature you control that shares a creature type with it"
- `<name> card in your graveyard` (3): Desmond Miles [static] "Assassin card in your graveyard"; Cid, Timeless Artificer [static] "Artificer card in your graveyard"; Katara, Seeking Revenge [static] "Lesson card in your graveyard"
- `<name> that player controls` (1): Dark Salvation [spell] "Zombie that player controls"
- `<type> on the battlefield with the same name as the exiled card` (1): Strata Scythe [static] "land on the battlefield with the same name as the exiled card"
- `opponent whose life total is less than half their starting life total` (1): Anya, Merciless Angel [static] "opponent whose life total is less than half their starting life total"
- `other <type> on the battlefield named <name>` (1): Relentless Rats [static] "other creature on the battlefield named Relentless Rats"
- `<type> you control but don't own` (1): Herald of Leshrac [static] "land you control but don't own"
- `other <type> named <name> you control` (1): Seven Dwarves [static] "other creature named Seven Dwarves you control"
- `greatest power among other <name> you control and <name> cards in your graveyard` (1): Skanos Dragonheart [trigger] "greatest power among other Dragons you control and Dragon cards in your graveyard"
- `<name> token defending player controls` (1): Bloodvial Purveyor [trigger] "Blood token defending player controls"
- `<type> it is blocking` (1): Guardian of the Gateless [trigger] "creature it is blocking"
- `times this <type> has mutated` (1): Huntmaster Liger [trigger] "times this creature has mutated"
- `snow <type> you control` (2): Priest of the Haunted Edge [activated] "snow lands you control"; Drift of the Dead [static] "snow lands you control"
- `<type> you control named <name>` (1): Walker of the Wastes [static] "land you control named Wastes"
- `different kinds <kind> counter among <type> you control` (1): Perrie, the Pulverizer [trigger] "different kinds of counters among permanents you control"
- `sorcery cards in all graveyards` (1): Magnivore [static] "sorcery cards in all graveyards"
- `card with cycling in your graveyard` (1): Vile Manifestation [static] "card with cycling in your graveyard"
- `graveyard with seven or more cards in it` (1): Master's Councillors [static] "graveyard with seven or more cards in it"
- `<kind> counter among <name> you control` (1): Chong and Lily, Nomads [trigger] "lore counter among Sagas you control"
- `<type> in your party` (2): Allied Assault [spell] "creatures in your party"; Ravager's Mace [static] "creature in your party"
- `name sticker on this <name> with seven or fewer letters` (1): Last Voyage of the _____ [static] "name sticker on this Aura with seven or fewer letters"
- `<name> token you control` (1): Academy Instructor [static] "Officer token you control"
- `name sticker on this <name> with eight or more letters` (1): Fight the _____ Fight [static] "name sticker on this Aura with eight or more letters"
- `<color> mana symbols in the mana costs of cards in your graveyard` (1): Umbra Stalker [static] "black mana symbols in the mana costs of cards in your graveyard"
- `nonbasic <type> the chosen player controls` (1): Skyshroud War Beast [static] "nonbasic lands the chosen player controls"
- `name sticker on it` (1): _____ _____ _____ Trespasser [activated] "name sticker on it"
- `card named <name> in your graveyard` (2): Growth Cycle [spell] "card named Growth Cycle in your graveyard"; Compound Fracture [spell] "card named Compound Fracture in your graveyard"
- `other <type> you control named <name>` (1): Timberpack Wolf [static] "other creature you control named Timberpack Wolf"
- `<type> cards in all graveyards` (1): Cantivore [static] "enchantment cards in all graveyards"
- `<type> the chosen player controls` (1): Lost Order of Jarkeld [static] "creatures the chosen player controls"
- `cards named <name> in all graveyards` (2): Muscle Burst [spell] "cards named Muscle Burst in all graveyards"; Kjeldoran War Cry [spell] "cards named Kjeldoran War Cry in all graveyards"
- `<type> you control with an art sticker plus the number of cards in your graveyard with an art sticker` (1): Roxi, Publicist to the Stars [static] "permanents you control with an art sticker plus the number of cards in your graveyard with an art sticker"
- `tapped <type> the chosen player controls` (1): Pallimud [static] "tapped lands the chosen player controls"

