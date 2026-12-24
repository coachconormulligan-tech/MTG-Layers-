# Save-and-restore check (whole pool)

34740 faces, 65372 units round-tripped, 4 findings, 0 card errors.

## fields.oracleText (3)

- **Sunfrill Imitator** trigger 0 [rt-field]: fields.oracleText: "You may have this creature become a copy of another target Dinosaur you control, except its name is this card and target creature has this ability." -> "This creature becomes a copy of another target Dinosaur you control, except its name is this card and target creature has this ability."
- **Galadriel, Elven-Queen** trigger 0 (vote dominion) [rt-field]: fields.oracleText: "If dominion gets more votes, the Ring tempts you, then you put a +1/+1 counter on your Ring-bearer." -> "The Ring tempts you, then you put a +1/+1 counter on your Ring-bearer."
- **Airtight Alibi** trigger 2 [rt-field]: fields.oracleText: "Untap enchanted creature. Target creature gains hexproof until end of turn. If it's suspected, it's no longer suspected." -> "Untap enchanted creature. Target creature gains hexproof until end of turn. If it's suspected, target creature's no longer suspected."

## effects, fields._excludeAbilitySource, fields._nonTargetingSelection, fields.oracleText, lists.info, lists.kind, lists.single (1)

- **Creepy Puppeteer** trigger 1 [rt-picker]: effects: {"_autoTargetSource":true,"_pronounTarget":true,"affectsSelf":true,"desc":"that creature have base P/T 4/3. Applies to: this permanent (self)","isSpellEffect":true,"layer":"7b","ownerId":"player_0","params":{"power":4,"toughness":3},"scope":"targeted","sourceName":"Creepy Puppeteer (trigger)","targetId":"<Creepy Puppeteer @player_0>","type":"set_pt"} -> None; effects: None -> {"_nonTargetingSelection":true,"affectsSelf":true,"desc":"Another target attacking creature have base P/T 4/3. Applies to: Creature attacking","isSpellEffect":true,"layer":"7b","ownerId":"player_0","params":{"power":4,"toughness":3},"scope":"targeted","sourceName":"Creepy Puppeteer (trigger)","targetId":"<Creepy Puppeteer @player_0>","type":"set_pt"}; fields._excludeAbilitySource: None -> true; fields._nonTargetingSelection: None -> true; fields.oracleText: "You may have that creature's base power and tough

