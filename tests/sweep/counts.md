# Counts no reader takes

Every "for each" / "the number of" count the parser produces, read by `_computeForEachCount` on a board set up for it (`python3 tests/sweep.py --counts`; see "Count probe" in tests/sweep.js). **unread**: no reader, counted as 0 without a word. **zero**: 0 on a board where it should not be (an honest 0 the board lacks, or a wrong reader). Cards legal in no format are left out. Most-played first.

Totals: read 727, by hand 47, zero 23, unread 6

## unread (4 shapes, 4 counts)

- `<type> card revealed this way, you create a <name>/<name> <color> and <color> <name> <type> token` (1): Phabine, Boss's Confidant [trigger] "land card revealed this way, you create a 1/1 green and white Citizen creature token"
- `foretold card you own in exile` (1): Alrund, God of the Cosmos [static] "foretold card you own in exile"
- `<type> chosen before it` (1): Starlight Spectacular [trigger] "creature chosen before it"
- `name sticker on it that begins with the chosen letter` (1): _____ _____ Rocketship [trigger] "name sticker on it that begins with the chosen letter"

## zero (22 shapes, 23 counts)

- `other attacking <type> that shares a <type> type with it` (1): Shared Animosity [trigger] "other attacking creature that shares a creature type with it"
- `time it has attacked this turn` (1): Moraug, Fury of Akoum [static] "time it has attacked this turn"
- `other <type> you control with the same name as that <type>` (1): Mirror Box [static] "other creature you control with the same name as that creature"
- `<name> that player controls` (1): Dark Salvation [spell] "Zombie that player controls"
- `<type> on the battlefield with the same name as the exiled card` (1): Strata Scythe [static] "land on the battlefield with the same name as the exiled card"
- `opponent whose life total is less than half their starting life total` (1): Anya, Merciless Angel [static] "opponent whose life total is less than half their starting life total"
- `<type> you control but don't own` (1): Herald of Leshrac [static] "land you control but don't own"
- `greatest power among other <name> you control and <name> cards in your graveyard` (1): Skanos Dragonheart [trigger] "greatest power among other Dragons you control and Dragon cards in your graveyard"
- `<type> it is blocking` (1): Guardian of the Gateless [trigger] "creature it is blocking"
- `times this <type> has mutated` (1): Huntmaster Liger [trigger] "times this creature has mutated"
- `different kinds <kind> counter among <type> you control` (1): Perrie, the Pulverizer [trigger] "different kinds of counters among permanents you control"
- `graveyard with seven or more cards in it` (1): Master's Councillors [static] "graveyard with seven or more cards in it"
- `<kind> counter among <name> you control` (1): Chong and Lily, Nomads [trigger] "lore counter among Sagas you control"
- `<type> in your party` (2): Allied Assault [spell] "creatures in your party"; Ravager's Mace [static] "creature in your party"
- `name sticker on this <name> with seven or fewer letters` (1): Last Voyage of the _____ [static] "name sticker on this Aura with seven or fewer letters"
- `name sticker on this <name> with eight or more letters` (1): Fight the _____ Fight [static] "name sticker on this Aura with eight or more letters"
- `nonbasic <type> the chosen player controls` (1): Skyshroud War Beast [static] "nonbasic lands the chosen player controls"
- `name sticker on it` (1): _____ _____ _____ Trespasser [activated] "name sticker on it"
- `transformed <type> you control` (1): Mutagen Connoisseur [static] "transformed permanent you control"
- `<type> the chosen player controls` (1): Lost Order of Jarkeld [static] "creatures the chosen player controls"
- `<type> you control with an art sticker plus the number of cards in your graveyard with an art sticker` (1): Roxi, Publicist to the Stars [static] "permanents you control with an art sticker plus the number of cards in your graveyard with an art sticker"
- `tapped <type> the chosen player controls` (1): Pallimud [static] "tapped lands the chosen player controls"

