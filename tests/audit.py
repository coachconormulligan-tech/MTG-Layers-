#!/usr/bin/env python3
"""Behavioural audit of the Layer Inspector's target pickers.

    python3 tests/audit.py --pilot               # the 300 best-ranked relevant cards, then write the report
    python3 tests/audit.py                       # every card in the cached bulk file (slow)
    python3 tests/audit.py --limit 2000          # the first N cards by name (quick trial)
    python3 tests/audit.py --only "Name" ...     # audit just these cards and print every unit
    python3 tests/audit.py --report              # rebuild the report from the last run's raw results
    python3 tests/audit.py --diff OLD_RAW        # list units whose findings differ from a saved copy of a
                                                 # run (copy ~/Library/Caches/layer-inspector/audit-raw.jsonl.gz first)

tests/sweep.py asks "did this sentence produce an effect?". This asks what the site does with a
spell or ability once a user fires it and picks its target. Every card is added last to the fixed
two-player board in tests/audit-board.json and each thing a user fires and then targets is a unit:
a spell, a triggered ability, an activated ability, each "or" option of one. Abilities are fired with
exactly the arguments the site passes (ui-abilities.js).

A unit whose own text names one permanent target ("singular") is checked twice:

  Check 2  The site shows a single-target picker (not nothing, not a multi-target one), and the
           permanents in it are the ones the text allows. The text is read by a small closed-vocabulary
           interpreter in tests/audit.js that never calls the parser. Findings: no-picker,
           picker-kind-<kind>, empty-list, list-mismatch. A copy ("Target X becomes a copy of
           another target Y") also has its copy picker checked against Y (copy-empty-list,
           copy-list-mismatch), and "target player / opponent gains control of" its player list
           (player-list-mismatch); the first copy candidate, or the opponent, is then picked for Check 1.
  Check 1  Choosing no target changes no permanent, and choosing each listed permanent changes exactly
           that permanent. Findings: changes-with-no-target, target-changes-others,
           target-changes-nothing, source-change-lost-on-pick (the fired ability changed its own
           card with no target, and picking another permanent took that change away: the card's
           half followed the pick, Drana, Kalastria Bloodchief). (no-op-on-some, mixed-subject: information, not findings.)
           mixed-subject: the text outside the target's own clause also names the source ("this
           creature", its name) or a group, so changes to those are not counted against the target.
           When it names the source and the source is picked as its own target, a pick that changed
           the source is judged neither way (selfPickUnjudged: the change may come from the words
           about the source), so it is not a no-op-on-some; a pick that changed nothing still is.
           A rule about attacking, blocking or being targeted that the site keeps as a trait
           ("Target creature can't block this turn", "… gets +2/+0 and can't be blocked", "Put a
           +1/+1 counter on target creature. It can't be blocked this turn") must reach the chosen
           target as a "Can't …" trait in those words (rule-trait-missing), naming the card, not
           the fired ability (rule-trait-names-ability). "Can't be regenerated / countered",
           "becomes blocked", "is dealt damage" stay skipped (not-a-layer-effect), as does a rule
           after damage ("deals 2 damage to target creature. That creature can't block").
           So is a requirement: "Target creature attacks / blocks [this creature] this turn if able",
           "… must be blocked this turn if able", "you may have target creature block it …", "All
           creatures able to block target creature this turn do so", and a picked player's group
           ("Creatures target player controls attack this turn if able"; "… attack you if able"
           picked for yourself may change nothing). The trait must begin with its verb and end with
           "if able"; "blocks it" names the card when the ability is the card's activated ability or
           a trigger about the card, and is otherwise skipped (requirement-of-another: Fighter
           Class, Grappling Hook); "blocks it" of an earlier target leaves that target one-shot.
           So is "doesn't untap during its controller's (next) untap step" ("Tap target creature. It
           doesn't untap …", "Target permanent doesn't untap …", "Those creatures don't untap …"): the
           trait must begin "Doesn't untap during" and end "[next ]untap step"; the tap stays the
           player's. Not "during target player's next untap step".
           "Goad / suspect / detain target …" is checked the same way: the chosen target alone must get
           the Goaded / Suspected / Detained trait (rule-trait-missing). A later sentence about the target
           through "it" / "that creature" is read after "Until end of turn," / "Until your next
           turn,", "If you do," / "If it isn't a creature," and as "You may have it gain / get /
           become / lose …" (not "become no longer …"), also when "a counter on up to one /
           another / each of up to two target …" came before.
           Before target-changes-nothing is reported, the board is adjusted in the one way the text
           asks for and the targets are tried again: a listed permanent is handed to the opponent
           ("gain control of"), given the keyword being removed ("loses first strike"), the source
           is tapped ("for as long as this creature remains tapped"), the source is given the
           counters its text asks for ("if it has four or more quest counters on it"), every listed
           permanent is given the counters its target's words ask for ("for as long as it has a flood
           counter on it": the site leaves placing a spell's counter to the player), every listed permanent is
           made enchanted or equipped ("for as long as that creature is enchanted"), the chosen
           land type becomes Island, or the spell's Kicked / Bargained toggle is switched on. A unit that then changes
           its target is information (shown-on-adjusted-board). board-cannot-show, also
           information: every listed permanent already has the keywords given or is already yours,
           or the only continuous effect sits in a sentence with its own "if".

A unit whose text names more than one target, or "up to N / N / X / any number of target …", is read target by target
(classifyTargets in tests/audit.js). Only the targets that are the subject of a continuous effect
count; the others are one-shot actions the site does not model ("Destroy target land. Up to two target
creatures can't block" is skipped as "multiple-targets: one-shot-action"). One such target of one
("up to one target creature gets +1/+1") is a singular unit as above. One target of up to N or N
(N >= 2; X is 2) expects the multi-target picker with N picks ("any number of": at least two); two or more targets of one each expect one
picker per target ("slotted"), slot k being the k-th target of the text. Findings: picker-not-multi,
max-targets-mismatch, picker-not-slotted, slot-count-mismatch, then per list (marked [pick 1] or
[slot N]) empty-list and list-mismatch against that target's own phrase (plural words read as
singular), and Check 1 on each list with the others left empty. A multi-target picker is also tried
with two targets at once (second-pick-changes-nothing). "Another target creature" after an earlier
target means one other than that target, which is not checked: whether the source is listed there is
not judged. Skip reasons of such units start with "up-to: ", "n-target: ", "any-number: " or
"multiple-targets: ".

A modal spell ("Choose one —", Spree, Tiered, Escalate, Entwine, pawprints) is a unit per mode: the
mode is picked alone as the Modes pop-up does it, and the unit is read from that mode's line as a spell
of that one line would be (label "mode N"; skip reasons start with "mode: "). When the spell lets two or
more modes be picked, every two modes that each name one target are also picked together (label
"modes N+M"): the site must show one picker per mode for exactly those two (picker-not-modal,
modal-modes-mismatch), each mode's list is judged against its own line ([mode N] empty-list,
list-mismatch), a target for one mode with the other left empty must change only itself, and a target
for each at once must change both (second-mode-changes-nothing).

An Aura is a unit of its own (kind "attach"), read from its "Enchant ..." line ("Enchant ... card in a
graveyard" is skipped as "attach: enchant-card"; "Enchant player" / "Enchant opponent" is the player
unit below), on
the fixed board plus witnesses only this unit sees: an opponent's and your creature with hexproof, your
creature with shroud, an opponent's creature with protection from enchantments, one with protection from
the Aura's colour and one of yours with protection from another colour. Check 2: the site attaches with
the single picker, which lists what the line allows, less the Aura itself (CR 303.4d), shroud, an
opponent's hexproof (an Aura spell targets) and protection from the Aura (CR 702.16c, judged from the
witness's words and the Aura's colours and types). Check 1: with nothing attached no permanent changes;
attached to each listed permanent, that permanent changes and no other (attach-changes-nothing,
target-changes-others), and a plain "Enchanted creature gets +N/+N / has <keywords>" shows more than
the Enchanted trait (grant-not-applied; a keyword may carry its number or quality: "poisonous 3",
"nonbasic landwalk", "protection from black", isGrantKeyword in tests/audit.js). Words of the Aura
about itself are not counted, nor, when the Aura names a group, changes to other permanents
(mixed-subject). A group counts only as the subject of a clause in a static line (staticGroupSubject in
tests/audit.js, shared by the equip, crew and saddle units): "Other creatures you control get -1/-1",
"All creatures able to block enchanted creature do so", "As long as enchanted land is a basic
Mountain, Goblin creatures get +1/+0", "Creatures that share a color with equipped creature get
+1/+1". Not a group that is only counted ("gets +1/+1 for each creature you control"), one in a
triggered or activated ability (neither is applied by attaching), damage ("All damage that would be
dealt to enchanted creature ..."), "This effect doesn't remove Auras and Equipment ...", or words such
as "each combat", "all abilities", "each opponent".

A fired "attach it / this Equipment / this Aura / <its name> to [up to one] target ..." is an ordinary
unit (Embercleave, Felidar Umbra, the Licids): the site attaches the card to the target once it is
picked (Battlefield._applyFiredAttach), so the target must change as an equip does. "It" counts only
when the words make it the card (attachIsSource in tests/audit.js): the card is an Aura or Equipment, or
the ability makes it an Aura ("becomes an Aura enchantment ... Attach it"), and "it" is in an activated
ability or a trigger whose own subject is the card ("When this Equipment enters / is turned face up");
otherwise "attach-not-the-source" (Sigarda's Aid's "Whenever an Equipment you control enters", a token
the ability makes, Hammer of Nazahn's "that Equipment"). "Attach target Equipment / Aura [you control]
to target creature ..." (Brass Squire, Magnetic Theft, Aura Finesse) is a unit with a picker per target
(slot 1 the Aura or Equipment, slot 2 what it goes on), judged on the board plus witnesses only it sees
(an unattached Equipment of each player's, an Aura of each player's on one of their creatures; a
spell is cast again after they are added, as a picker leaves out what arrived after its spell). Check 2:
each list against its target's words. Check 1: nothing changes with neither or only the first picked
(changes-with-one-target); with the first listed Aura or Equipment, each permanent of slot 2 must change
alone (with what that Aura was on before), and likewise each listed Aura or Equipment with the first of
slot 2; clearing both must put the board back (attach-not-undone).

"Whenever a creature you control enters, [you may] attach this Equipment / this Aura to it / that creature"
(Sai of the Shinobi, Prison Term) is a unit too although it targets nothing (classifyAttachToPronoun): the
site offers a pick, checked against the words of the trigger's condition, or "nontoken creature you
control" for a card the ability puts onto the battlefield (Deathrender). Hexproof and shroud do not count,
protection from the card does, judged on the board plus witnesses for these and a creature of the named
kind on each side; each pick must change that creature alone.

"Attach up to one target Equipment you control to it / to her / to this card" (Cloud, Ex-SOLDIER; Amy Rose), "... to that
creature", the one that entered (Kemba, Kha Enduring), and "you may attach an Equipment you control to it" (Resolute Strike,
Yuffie, Materia Hunter; not a target) are units too (classifyAttachOther, auditFiredAttachOther): the Equipment's picker, and
beside it one for the creature that entered or the ability's other target. Judged on the board plus Equipment with shroud,
hexproof and mana value 3, and a creature of the named kind and one with protection from artifacts on each side. Check 2: each
list against its words, again with the other half picked (protection from artifacts, "if it's a Warrior", the Equipment Yuffie
just took). Check 1: each Equipment changes only where it goes, and clearing the pick puts the board back. Amy Rose's X is her
recipes' to check.

"Attach any number of [target] Equipment you control to it / to target creature you control" (Armory Automaton, Beatrix, Loyal
General; with Auras: Ardenn, Heavenly Blademaster, Bruna) and "attach all Equipment you control to this card" (Balan, Vulshok
Battlemaster; no picker) are units too (classifyAttachMany, auditFiredAttachMany): a list per pick and one more, beside a picker for
a target or chosen permanent they go on. Check 2: the first list for each permanent they can go on (a target that can't be attached
is listed, stays where it is and the row says so: not-attached-unsaid; a choice that targets nothing is not listed), and the second
list without the first pick. Check 1: two picks leave the board as attaching the two by hand does, the first taken back leaves the
second alone, and removing the ability puts the board back.

"Exchange control of two target creatures", "... of target X and [another] target Y", "... of this creature
and [up to one] target Y" (Switcheroo, Oko, Thief of Crowns, Gilded Drake) is a unit too (classifyExchange,
auditFiredExchange in tests/audit.js): the site's Exchange pop-up, Permanent A and Permanent B
(getExchangeControlCandidates), judged on the board plus hexproof, shroud and protection witnesses added
before it is fired (a mode of a modal spell gets none). Check 2: the pop-up is there and of the right kind
(no-exchange-picker, exchange-mode-mismatch; with "this ...", A is the card: exchange-self-not-the-card);
A's and B's lists against each target's words; then B as narrowed by each of a few A against the pair rule
the words state ("that share a card / permanent type", "controlled by different players", "that shares one
of those types with it", B not A) (pair-list-mismatch); a bound against A ("with power less than or equal
to that creature's power") is not judged. Check 1: nothing changes with no pick or with A alone; a pair of
two players' permanents swaps exactly those two controllers (exchange-not-swapped, target-changes-others),
one player's pair changes nothing, and clearing the picks puts the board back (exchange-not-undone).
Juxtapose, "that spell" (Perplexing Chimera), "those permanents" and an exchange with a spell are skipped.

"This creature / ~ / it becomes a copy of [up to one] [another] target ..." (Cryptoplasm, Mirage Mirror,
Thespian's Stage, Absorbing Man) is a unit too (classifySelfCopy, auditFiredSelfCopy): the target is what is
copied, picked in the copy picker (getCopyCandidates), and what changes is the card. "It" is the card only
with no target before it. Judged with the same witnesses as an exchange. Check 2: a copy picker is there
(no-copy-picker) and lists what the words after "a copy of" allow (copy-empty-list, copy-list-mismatch).
Check 1: nothing changes before a pick; each listed permanent picked must change the card (copy-changes-
nothing, judged again with the unit's toggles answered Yes: "You may have this card become a copy ... If you
do") and nothing else ("... and that creature each get +2/+0" allows the copied one), give it the copied
name unless an "except its name is" keeps its own (copy-name-wrong), and clearing the pick must put the
board back (copy-not-undone). A copy of a card in a graveyard or exile and a group's copy are skipped.

"Change the text of target ... by replacing all instances of one color word / basic land type / creature
type with another" (Sleight of Mind, Magical Hack, Mind Bend, Artificial Evolution, Balduvian Shaman) is a
unit too (classifyTextChange, auditFiredTextChange): the text-change pop-up picks the target and the words
(getTextChangeCandidates, Battlefield.setTextChangeConfig). Judged with the exchange's witnesses plus a
white enchantment of each player's and one of yours with cumulative upkeep. Check 2: the pop-up is there
(no-text-change-picker) and lists what the target's words allow, "spell or" left out (empty-list,
list-mismatch). Check 1: nothing changes before a pick; each listed permanent with a word of its own of the
kinds the text names (read by the audit from its text and type line) replaced by another must change it
(text-change-changes-nothing) and nothing else (target-changes-others), and clearing the pick must put
the board back (text-change-not-undone).

A group that one picked player controls is a unit too: a spell or ability whose only target is "target
player / target opponent" and whose text gives "<group> target opponent / that player / they controls"
a continuous effect or a can't-rule ("Creatures target opponent controls get -1/-1", "Gain control of
all creatures target opponent controls"; not "attack if able", "don't untap", "phase out" (a picked
target that phases out is an ordinary unit: the site phases it out, so it changes alone), nor a group
of which that player chose one: "Other creatures they control"), and an "Enchant player / opponent" Aura
(label "player"), whose groups are its static "<group> enchanted player controls ..." and "Creatures
attacking enchanted player have ..." lines. Check 2: the site shows a player list (no-player-picker:
the opponent picker, the "target player" one or the enchanted-player one) offering the players the
words allow ("target opponent", "Enchant opponent": not you; player-list-mismatch). Check 1: with no
player picked nothing changes; with each listed player picked, only that player's group may change
(target-changes-others) and some of it must (player-changes-nothing). "Target opponent chooses a
creature they control. Other creatures they control …" (Goblin War Cry) has a second pick, the chosen
creature (the reference picker, getRefCandidates): with the player picked and nothing chosen nothing
changes (changes-before-choice), the list is that player's creatures (chosen-list-mismatch), and once
one is chosen it is left out (chosen-changed). A copy of a target ("becomes a
copy of another target creature") has its copy list judged with an opponent's and your hexproof
creature and your shroud creature added for that list alone.

Also reported: crash (an exception anywhere) and no-targeted-effect (the text names a target but the
parse produced no targeted effect, so there is no picker to audit - the sweep already covers
"sentence produced nothing"; it is its own low-priority cluster here). Units that are skipped always
carry a reason code, and the report counts them; a phrase the interpreter does not know is listed
under "Phrases not understood" so the vocabulary can be grown on purpose.

An Equipment's "Equip [quality] {cost}", "Reconfigure" or "Fortify" line is a unit of its own (kind
"equip", auditEquip in tests/audit.js), read by the audit: "Equip" is a creature you control, "Equip
[quality]" a [quality] creature you control (a quality naming a card type is that type; one defined in
the reminder text, Mjolnir's "worthy", is read from the definition), Reconfigure another creature you
control, Fortify a land you control. On the board plus witnesses only this unit sees (your hexproof,
shroud, protection from artifacts / the Equipment's colour / another colour, creature token, commander,
planeswalker, a creature of each subtype the quality names), the list of getEquipCandidates (what the
Equip pop-up shows) must be what the line allows less the Equipment, shroud and protection from it;
hexproof stays. Findings: equip-not-detected, single-picker-shown, empty-list, list-mismatch, blocked,
creature-equip-not-blocked (CR 301.5c / 704.5p, also tried with the Equipment made an artifact
creature), changes-with-no-target, target-changes-others, attach-changes-nothing, grant-not-applied
(the first two not when a static line gives a group a continuous effect, as for an Aura).

The state-based actions (Battlefield.judgeStateBased, CR 704.5) are judged with both: an Aura or
Equipment must stay on each permanent its line allows (falls-off-at-once; falls-off-turned-over: a double-faced one turned over) and an Aura must fall off
every other one it is put on by force (stays-on). A card that switches the "legend rule" off (kind
"legend", auditLegendRule) is put beside two legendary creatures, tokens, artifacts and creatures of the
subtype it names of each player: exactly those its words name may stay (legend-rule).

What a card says about players is a unit of its own (kind "players", auditPlayers), read from its words:
"you have / gain hexproof, shroud, protection from …" (protected-player-listed: "target player" of an
opponent's spell still lists you, or of your own when the words stop it too; own-player-left-out),
"any player / only your opponents may activate this ability" (activators-mismatch,
activated-by-the-wrong-player), and "gain control of target spell / opponent" (control-of-no-permanent).

A "Crew N" or "Saddle N" line names no target and is a unit of its own (kind "crew" / "saddle",
auditCrew in tests/audit.js), read from the card's own lines: it is fired as the site fires it
(applyCrew / applySaddle) on the fixed board and its pseudo-permanent then removed as the timeline's
Remove button does. Findings: crew-not-detected / saddle-not-detected (the site offers no Crew / Saddle
ability for the line), crew-not-applied / saddle-not-applied, crew-no-trait / saddle-no-trait,
creature-before-crewed (a Vehicle printed without the creature type is a creature before it is crewed),
crewed-not-artifact-creature, crewed-pt-differs (not its printed P/T, judged only when the card has no
P/T words of its own), saddle-changes-more (the Mount changes beyond the Saddled trait),
crew-changes-others / saddle-changes-others (unless a static line of the card gives a group a continuous
effect, as for an Aura: "Pirates you control get +1/+0"), remove-leaves-change.

A quoted ability that names a target ('Equipped creature has "{T}: Target creature gets -1/-1 until
end of turn"', 'Until end of turn, each Vampire you control gains "{T}: Gain control of target
creature."', 'Create a 1/1 Mercenary token with "{T}: Target creature you control gets +1/+0 …"') is a
unit of its own (kind "quoted", auditQuoted in tests/audit.js): its source is the permanent that gets
it (CR 113.7), so it is granted the way the site does it and fired from that permanent. On the fixed
board plus witnesses only this unit sees ("your bearer", a creature you control or the land /
artifact / planeswalker / subtype the grant's words name, your commander when they name one; an
opponent's hexproof creature; one with protection from the bearer's colour and one with protection
from the granting card's colour), the grant is made: an Equipment is attached to the bearer, an Aura
attached through its picker, a spell cast or an ability fired with its own target (if any) set to the
bearer, a Saga given the lore counters of the chapter, a token made from the creating words (the site
never creates a token: the user adds its card), a static grant left to reach the bearer; the
grant's own condition is met where the board can show it (seven cards in your graveyard, no cards in
hand). An emblem's quote ("You get an emblem with "…"") is granted as the Emblem panel does it: the
emblem is made from the sentence's quotes ("<Planeswalker> Emblem", colourless) and added with
Battlefield.addEmblem, yours, or the opponent's for "target / each opponent gets"; the bearer is the
emblem (no permanent, so never in the expected lists), and its ability is fired from it as the
panel's Trigger / Activate buttons do. "quoted: emblem-owner" is an emblem whose owner the words do
not say. A target inside a quote inside the quote ("quoted: nested-quote") and a static quote
("quoted: not-an-ability") are skipped. The bearer is the permanent that then has the quote among its
abilities; when the words say which one it must be (the attached or targeted permanent, the token,
the card itself, "creatures you control", the subtype the bearer was made of, "commander creatures
you own") one that lacks it is quote-not-granted; a quote the bearer has but whose words changed on
the way (the granting card's name read as "this card" on the bearer) is quote-text-changed; one the
site offers no button for is quote-not-fireable. The bearer's ability is then fired as the site fires
it (triggerPlans / activatedPlans on the bearer) and audited like any fired unit, read by the audit's
own interpreter with "this creature" the bearer and "you" its controller, protection judged as well
(from the bearer, by the witness's words). Skip reasons of these units start with "quoted: ".

Results: tests/audit/report.md, tests/audit/clusters.json; raw results are cached in
~/Library/Caches/layer-inspector/audit-raw.jsonl.gz. Clusters are sorted by the best (lowest) EDHREC
rank among their cards, then by size. No network. tests/audit.js does the work; this file selects
cards, runs it in chunks and clusters what comes back.
"""
import argparse
import collections
import gzip
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sweep  # noqa: E402  (load_cards, app_scripts, Templater, paths)

ROOT = sweep.ROOT
CACHE_DIR = sweep.CACHE_DIR
RAW = os.path.join(CACHE_DIR, 'audit-raw.jsonl.gz')
OUT_DIR = os.path.join(ROOT, 'tests', 'audit')
JSC = sweep.JSC

CHUNK = 40
CHUNK_TIMEOUT = 300      # seconds for a chunk of CHUNK cards
CARD_TIMEOUT = 60        # seconds for one card when hunting down a hang
PILOT_SIZE = 300
PILOT_ALWAYS = ('Armored Guardian',)
# Read for choosing and ranking cards only. They are not passed to the engine: a card object that ends up
# inside a parsed effect (a copy source) would carry them into the results.
EXTRA_FIELDS = ('legalities', 'edhrec_rank', 'released_at')

# "target ... creature|permanent|... ... gets|gains|..." within one sentence.
PILOT_RE = re.compile(r'\btarget\b[^.\n]*?\b(?:creature|permanent|artifact|enchantment|land|planeswalker)\b'
                      r'[^.\n]*?\b(?:gets|gains|gain|has|have|becomes|become|loses|lose)\b', re.I)

# Display order and one-line meaning of each finding code.
CODES = [
    ('crash', 'An exception while firing, listing targets or choosing a target.'),
    ('no-picker', 'The text names one permanent target and the parse has a targeted effect, but the site offers no target list at all.'),
    ('picker-kind-multi', 'The site shows a multi-target ("up to N") picker for a one-target text.'),
    ('picker-kind-slotted', 'The site shows one picker per slot for a one-target text.'),
    ('picker-kind-modal', 'The site shows per-mode pickers for a one-target text.'),
    ('picker-not-multi', 'The text names one target of up to N (N >= 2), but the site shows no multi-target picker.'),
    ('max-targets-mismatch', 'The multi-target picker allows a different number of targets than the text.'),
    ('picker-not-slotted', 'The text names two or more separate targets, but the site shows no picker per target.'),
    ('slot-count-mismatch', 'The site shows a different number of target pickers than the text names targets.'),
    ('empty-list', 'The target list is empty although the text allows permanents on the board.'),
    ('list-mismatch', 'The target list differs from the permanents the text allows.'),
    ('copy-empty-list', 'The copy picker ("copy…") is empty although the words after "a copy of" allow permanents on the board.'),
    ('copy-list-mismatch', 'The copy picker lists other permanents than the words after "a copy of" allow.'),
    ('player-list-mismatch', 'A player picker ("target player / target opponent / another player gains control of", a group target opponent controls, the enchanted player) offers other players than the text allows.'),
    ('no-player-picker', 'The text gives a group that target player / target opponent / the enchanted player controls a continuous effect, but the site offers no player list.'),
    ('player-changes-nothing', 'With a player picked, no permanent of the group that player controls changes.'),
    ('chosen-list-mismatch', 'The list of what the picked player chooses ("Target opponent chooses a creature they control") offers other permanents than that player\'s of that kind.'),
    ('changes-before-choice', 'With the player picked but nothing chosen yet, some permanent changes.'),
    ('chosen-changed', 'The permanent the player chose changes, although the group is "other" than it.'),
    ('changes-with-no-target', 'With no target chosen, some permanent changes.'),
    ('target-changes-others', 'With a target chosen, a permanent other than the target changes.'),
    ('target-changes-nothing', 'Choosing any listed target changes nothing.'),
    ('source-change-lost-on-pick', 'With no target chosen the ability changes its own card, but with another permanent chosen the card is back as it was.'),
    ('rule-trait-missing', 'The target\'s words say it "can\'t attack / block / be blocked / be the target", but the chosen target gets no "Can\'t ..." trait saying so.'),
    ('rule-trait-names-ability', 'A "Can\'t ..." trait of the target names the fired ability ("... (activated)") instead of the card with the ability.'),
    ('second-pick-changes-nothing', 'Of an "up to N" picker, a target chosen in the second pick (with one in the first) changes nothing.'),
    ('picker-not-modal', 'Two modes of a modal spell that each name one target are picked, but the site shows no picker per mode.'),
    ('modal-modes-mismatch', 'The per-mode pickers are not for the two modes picked.'),
    ('second-mode-changes-nothing', 'Two modes picked, a target chosen for each: one of the two targets changes nothing.'),
    ('no-targeted-effect', 'The text names one permanent target but the parse produced no targeted effect.'),
    ('crew-not-detected', 'A "Crew N" line the site offers no Crew ability for.'),
    ('saddle-not-detected', 'A "Saddle N" line the site offers no Saddle ability for.'),
    ('crew-not-applied', 'Crewing made no pseudo-permanent.'),
    ('saddle-not-applied', 'Saddling made no pseudo-permanent.'),
    ('crew-no-trait', 'Crewed, the Vehicle lacks the Crewed trait.'),
    ('saddle-no-trait', 'Saddled, the Mount lacks the Saddled trait.'),
    ('creature-before-crewed', 'A Vehicle printed without the creature type is a creature before it is crewed.'),
    ('crewed-not-artifact-creature', 'Crewed, the Vehicle is not an artifact creature (CR 702.122a).'),
    ('crewed-pt-differs', 'Crewed, the Vehicle does not have its printed power and toughness, and its text has no P/T words of its own.'),
    ('saddle-changes-more', 'Saddled, the Mount changes beyond the Saddled trait.'),
    ('crew-changes-others', 'Crewing changes a permanent other than the Vehicle (its text names no group).'),
    ('saddle-changes-others', 'Saddling changes a permanent other than the Mount (its text names no group).'),
    ('remove-leaves-change', 'After the crewed / saddled pseudo-permanent is removed, the board is not as before.'),
    ('changes-with-one-target', 'An "attach target Equipment to target creature" changes the board with only the Equipment picked.'),
    ('attach-not-undone', 'After an "attach target Equipment to target creature" has both its targets cleared, the board is not as before.'),
    ('attach-nothing', 'The text attaches an Aura or Equipment on the battlefield, and no choice the site offers attaches anything.'),
    ('not-attached-unsaid', 'A targeted Equipment that can not go on the permanent is not attached, and the row does not say why.'),
    ('no-exchange-picker', 'An "exchange control of ..." gets no Exchange pop-up.'),
    ('exchange-mode-mismatch', 'The Exchange pop-up is of the other kind ("two targets" against "this ... and target ...").'),
    ('exchange-self-not-the-card', 'In "exchange control of this creature and target ...", Permanent A is not the card itself (CR 113.7).'),
    ('pair-list-mismatch', "Permanent B's list, narrowed by a Permanent A, is not what the pair rule the words state allows."),
    ('exchange-not-swapped', "A pair of two players' permanents does not swap their two controllers."),
    ('exchange-not-undone', "After an exchange's picks are cleared, the board is not as before."),
    ('no-copy-picker', '"This creature becomes a copy of target ..." gets no copy picker.'),
    ('no-text-change-picker', '"Change the text of target ... by replacing ..." gets no text-change pop-up.'),
    ('text-change-changes-nothing', 'A listed permanent with a word of the kind the text names replaced by another does not change.'),
    ('text-change-not-undone', "After the text-change pop-up's pick is cleared, the board is not as before."),
    ('copy-changes-nothing', 'No permanent the copy picker lists makes the card a copy of it, even with the toggles answered Yes.'),
    ('copy-name-wrong', 'The card made a copy does not have the copied name, and no "except its name is" keeps its own.'),
    ('copy-not-undone', "After the copy picker's pick is cleared, the board is not as before."),
    ('quote-not-granted', 'A quoted ability naming a target never reaches the permanent its grant names (attached, targeted, the token, the card, its group).'),
    ('quote-text-changed', 'The permanent that gets a quoted ability has it in other words (the granting card\'s name read as "this card").'),
    ('quote-not-fireable', 'The permanent that gets a quoted ability has it, but the site offers no Trigger / Activate button for it.'),
]
CODE_ORDER = {c: i for i, (c, _) in enumerate(CODES)}
CHECK2_CODES = {'empty-list', 'list-mismatch', 'no-picker', 'copy-empty-list', 'copy-list-mismatch', 'player-list-mismatch', 'no-player-picker', 'chosen-list-mismatch'}


# ───────────────────────────── selecting cards ─────────────────────────────

def card_text(c):
    if c.get('oracle_text'):
        return c['oracle_text']
    return '\n'.join(f.get('oracle_text', '') for f in c.get('card_faces') or [])


def is_legal_somewhere(c):
    """Legal in some format, or not released yet (sweep.legal_or_unreleased)."""
    if not c.get('legalities'):
        return True          # field not available: do not exclude
    return sweep.legal_or_unreleased(c)


def rank_key(c):
    r = c.get('edhrec_rank')
    return (r is None, r if r is not None else 0, c['name'])


def pilot_cards(cards):
    picked = [c for c in cards if PILOT_RE.search(card_text(c)) and is_legal_somewhere(c)]
    picked.sort(key=rank_key)
    picked = picked[:PILOT_SIZE]
    names = {c['name'] for c in picked}
    for c in cards:
        if c['name'] in PILOT_ALWAYS and c['name'] not in names:
            picked.append(c)
    return picked


def strip_extra(c):
    """The engine gets the same card fields the sweep gives it."""
    c = dict(c)
    for k in EXTRA_FIELDS:
        c.pop(k, None)
    return c


# ───────────────────────────── running the engine ─────────────────────────────

def engine_cmd():
    node = shutil.which('node')
    if node:
        return [node, 'tests/audit.js']
    if os.path.exists(JSC):
        return [JSC, 'tests/audit.js', '--']
    sys.exit('No JavaScript engine found (need Node, or macOS jsc at %s).' % JSC)


def run_engine(cards, workdir, tag, timeout):
    """Returns (records, keywords, finished_cleanly)."""
    path = os.path.join(workdir, 'cards-%s.json' % tag)
    with open(path, 'w') as f:
        json.dump(cards, f)
    try:
        proc = subprocess.run(engine_cmd() + [os.path.join(workdir, 'scripts.json'), path], cwd=ROOT,
                              capture_output=True, text=True, timeout=timeout)
        out, ok = proc.stdout, proc.returncode == 0
    except subprocess.TimeoutExpired as e:
        out, ok = (e.stdout or b''), False
        if isinstance(out, bytes):
            out = out.decode('utf-8', 'replace')
    records, keywords = [], None
    for line in out.splitlines():
        if line.startswith('@@AUDIT '):
            try:
                records.append(json.loads(line[8:]))
            except ValueError:
                ok = False
        elif line.startswith('@@KEYWORDS '):
            keywords = json.loads(line[11:])
    return records, keywords, ok


def run_chunk(args):
    cards, workdir, tag = args
    records, keywords, ok = run_engine(cards, workdir, tag, CHUNK_TIMEOUT)
    if ok:
        return records, keywords
    # The engine died or hung somewhere in this chunk. Redo it one card at a time so the culprit
    # is named and every other card still gets a result.
    records = []
    for i, c in enumerate(cards):
        recs, kw, ok1 = run_engine([c], workdir, '%s-%d' % (tag, i), CARD_TIMEOUT)
        keywords = keywords or kw
        if ok1:
            records.extend(recs)
        else:
            records.append({'name': c['name'], 'face': 0, 'layout': c.get('layout'), 'typeLine': c.get('type_line', ''),
                            'units': [], 'skipped': [],
                            'errors': [{'stage': 'whole card', 'where': '',
                                        'msg': 'Engine hung (over %ds) or died while auditing this card' % CARD_TIMEOUT}]})
    return records, keywords


def run_audit(cards):
    workdir = tempfile.mkdtemp(prefix='layers-audit-')
    try:
        with open(os.path.join(workdir, 'scripts.json'), 'w') as f:
            json.dump(sweep.app_scripts(), f)
        jobs = [(cards[i:i + CHUNK], workdir, str(i // CHUNK)) for i in range(0, len(cards), CHUNK)]
        records, keywords, done, t0 = [], None, 0, time.time()
        with ThreadPoolExecutor(max_workers=max(1, (os.cpu_count() or 4) - 1)) as pool:
            for recs, kw in pool.map(run_chunk, jobs):
                records.extend(recs)
                keywords = keywords or kw
                done += 1
                sys.stderr.write('\r  %d/%d chunks, %d faces, %.0fs' % (done, len(jobs), len(records), time.time() - t0))
                sys.stderr.flush()
        sys.stderr.write('\n')
        return records, keywords or []
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def add_ranks(records, cards):
    ranks = {}
    for c in cards:
        r = c.get('edhrec_rank')
        ranks[c['name']] = r
        ranks[c['name'].split(' // ')[0]] = r
        for f in c.get('card_faces') or []:
            ranks.setdefault(f.get('name'), r)
    for rec in records:
        rec['edhrec'] = ranks.get(rec['name'])
    return records


def save_raw(records, keywords, meta):
    os.makedirs(CACHE_DIR, exist_ok=True)
    with gzip.open(RAW, 'wt', encoding='utf-8') as f:
        f.write(json.dumps({'keywords': keywords, 'meta': meta}) + '\n')
        for r in records:
            f.write(json.dumps(r) + '\n')


def load_raw(path=RAW):
    if not os.path.exists(path):
        sys.exit('No previous run at %s - run without --report first.' % path)
    with gzip.open(path, 'rt', encoding='utf-8') as f:
        head = json.loads(f.readline())
        return [json.loads(l) for l in f if l.strip()], head['keywords'], head.get('meta', {})


# ───────────────────────────── clustering ─────────────────────────────

def md(s):
    return str(s).replace('|', '\\|').replace('\n', ' / ')


def unit_label(u):
    s = u['kind']
    if u.get('index') is not None:
        s += ' %d' % u['index']
    if u.get('label'):
        s += ' (%s)' % u['label']
    return s


def rank_text(r):
    return 'rank %d' % r if r is not None else 'unranked'


def roles_key(roles):
    return ', '.join(sorted(set(roles))) or 'none'


def finding_detail(f):
    """One line describing a finding."""
    d = _finding_detail(f)
    if f.get('slot'):
        d = '[%s] %s' % (f['slot'], d)
    return d


def _finding_detail(f):
    c = f['code']
    if c in ('picker-not-multi', 'picker-not-slotted', 'max-targets-mismatch', 'slot-count-mismatch'):
        return 'text: %s, site: %s' % (f.get('expectedCount'), f.get('actual'))
    if c == 'second-pick-changes-nothing':
        return 'second pick %s' % f.get('target', '')
    if c in ('empty-list', 'list-mismatch', 'copy-empty-list', 'copy-list-mismatch'):
        return 'missing: %s; extra: %s' % (roles_key(f.get('missing', [])), roles_key(f.get('extra', [])))
    if c == 'player-list-mismatch':
        return 'text: %s, site: %s' % (', '.join(f.get('expectedPlayers', [])), ', '.join(f.get('actualPlayers', [])))
    if c == 'pair-list-mismatch':
        return '; '.join('with A %s: missing %s; extra %s' % (e['a'], roles_key(e.get('missing', [])), roles_key(e.get('extra', [])))
                         for e in f.get('examples', [])[:2])
    if c in ('exchange-not-swapped', 'exchange-not-undone', 'copy-name-wrong', 'copy-not-undone', 'text-change-changes-nothing', 'text-change-not-undone'):
        return '; '.join(e if isinstance(e, str) else e.get('target', '') for e in f.get('examples', [])[:3])
    if c == 'exchange-mode-mismatch':
        return 'text: %s, site: %s' % (f.get('expected'), f.get('actual'))
    if c == 'copy-changes-nothing':
        return 'tried %d' % f.get('tried', 0)
    if c in ('exchange-self-not-the-card', 'no-exchange-picker', 'no-copy-picker', 'no-text-change-picker'):
        return 'site: %s' % f.get('actual')
    if c == 'player-changes-nothing':
        return ', '.join(f.get('players', []))
    if c == 'changes-with-no-target':
        return '; '.join('%s: %s' % (x['role'], x['what']) for x in f.get('changed', [])[:4])
    if c == 'target-changes-others':
        return '; '.join('with %s chosen, %s' % (e['target'], ', '.join('%s (%s)' % (o['role'], o['what']) for o in e['others'][:3]))
                         for e in f.get('examples', [])[:2])
    if c == 'target-changes-nothing':
        return 'tried %d' % f.get('tried', 0)
    if c == 'source-change-lost-on-pick':
        return 'source with no target: %s; lost with %s chosen' % (f.get('source', ''), ', '.join(f.get('examples', [])))
    if c == 'crash':
        e = f.get('error', {})
        return '%s: %s (%s)' % (e.get('stage', ''), e.get('msg', ''), e.get('where', ''))
    if c == 'quote-not-granted':
        return 'bearer %s; has it: %s' % (f.get('bearer', ''), roles_key(f.get('holders', [])))
    if c == 'quote-text-changed':
        return 'on %s: %s' % (f.get('bearer', ''), f.get('onBearer', ''))
    if c == 'quote-not-fireable':
        return 'on %s' % f.get('bearer', '')
    return ''


def cluster_key(tp, f, u):
    c = f['code']
    if c == 'crash':
        e = f.get('error', {})
        return '%s / %s' % (e.get('where', ''), re.sub(r'\b(?:c|trig|act|spell|perm)_\w+', '<id>', e.get('msg', '')))
    if c in ('empty-list', 'list-mismatch') or c.startswith('picker-kind'):
        phrase = u.get('phrase') or ''
        if u.get('targets') and f.get('slot'):
            # The phrase of the list the finding is about.
            phrase = next((p.get('phrase') for p in u.get('picks', []) if p.get('pick') == f['slot'] and p.get('phrase')), phrase)
        base = tp.template('target ' + phrase)
        if u.get('targets'):
            base = '[%s] %s' % (u.get('expectKind'), base)
        if c in ('empty-list', 'list-mismatch'):
            base += ' / missing: %s / extra: %s' % (roles_key(f.get('missing', [])), roles_key(f.get('extra', [])))
        return base
    base = tp.template(u.get('text') or '')
    if c == 'changes-with-no-target':
        base += ' / changed: ' + roles_key(x['role'] for x in f.get('changed', []))
    elif c == 'target-changes-others':
        base += ' / others: ' + roles_key(o['role'] for e in f.get('examples', []) for o in e['others'])
    return base


def analyse(records, keywords):
    tp = sweep.Templater(keywords)
    totals = collections.Counter()
    skipped = collections.Counter()
    infos = collections.Counter()
    unknown_phrases = collections.defaultdict(list)       # phrase -> [(rank, card)]
    clusters = {}                                         # (code, key) -> {...}
    cards = set()
    for r in records:
        cards.add(r['name'])
        totals['faces'] += 1
        for e in r.get('errors', []):
            f = {'code': 'crash', 'error': e}
            u = {'kind': 'whole card', 'text': '', 'phrase': ''}
            key = ('crash', cluster_key(tp, f, u))
            c = clusters.setdefault(key, {'code': 'crash', 'key': key[1], 'members': []})
            c['members'].append({'card': r['name'], 'rank': r.get('edhrec'), 'unit': 'whole card', 'text': '', 'detail': finding_detail(f)})
            totals['findings'] += 1
        for s in r.get('skipped', []):
            skipped[s['reason']] += 1
            totals['skipped'] += 1
        for u in r.get('units', []):
            totals['units'] += 1
            if u.get('phraseUnknown'):
                unknown_phrases[u['phrase']].append((r.get('edhrec'), r['name']))
                totals['phrase_unknown'] += 1
            if u.get('mixed') and (u['mixed'].get('source') or u['mixed'].get('group')):
                infos['mixed-subject'] += 1
            for i in u.get('infos', []):
                infos[i['code']] += 1
            for f in u.get('findings', []):
                totals['findings'] += 1
                key = (f['code'], cluster_key(tp, f, u))
                c = clusters.setdefault(key, {'code': f['code'], 'key': key[1], 'members': []})
                c['members'].append({'card': r['name'], 'rank': r.get('edhrec'), 'unit': unit_label(u), 'text': u.get('text', ''),
                                     'detail': finding_detail(f)})
    out = []
    for c in clusters.values():
        ranks = [m['rank'] for m in c['members'] if m['rank'] is not None]
        c['best_rank'] = min(ranks) if ranks else None
        c['members'].sort(key=lambda m: (m['rank'] is None, m['rank'] if m['rank'] is not None else 0, m['card']))
        out.append(c)
    out.sort(key=lambda c: (c['best_rank'] is None, c['best_rank'] if c['best_rank'] is not None else 0, -len(c['members']), c['key']))
    return {'totals': totals, 'skipped': skipped, 'infos': infos, 'unknown': unknown_phrases, 'clusters': out, 'cards': len(cards)}


# ───────────────────────────── report ─────────────────────────────

def write_report(records, keywords, meta, scope):
    a = analyse(records, keywords)
    os.makedirs(OUT_DIR, exist_ok=True)
    by_code = collections.defaultdict(list)
    for c in a['clusters']:
        by_code[c['code']].append(c)
    per_code = {code: sum(len(c['members']) for c in cs) for code, cs in by_code.items()}
    L = ['# Behavioural audit report\n',
         'Generated by `python3 tests/audit.py` (%s) from the Scryfall oracle-cards file dated %s, against the board in '
         '`tests/audit-board.json`. See the docstring of `tests/audit.py` for how a unit is judged.\n' % (scope, meta.get('cards_updated', 'unknown')),
         '| | |\n|---|---|',
         '| Cards audited | %d (%d faces) |' % (a['cards'], a['totals']['faces']),
         '| Units audited (text names a permanent target the site models) | %d |' % a['totals']['units'],
         '| Units skipped | %d |' % a['totals']['skipped'],
         '| Audited units whose phrase the interpreter did not understand (list check not run) | %d |' % a['totals']['phrase_unknown'],
         '| Findings | %d in %d clusters |' % (a['totals']['findings'], len(a['clusters'])),
         '| Information only | %s |' % (', '.join('%s %d' % (k, v) for k, v in sorted(a['infos'].items())) or 'none'),
         '']
    L.append('## Findings per code\n')
    L.append('| Code | Findings | Clusters | Meaning |\n|---|---:|---:|---|')
    for code, meaning in CODES:
        if code in per_code:
            L.append('| `%s` | %d | %d | %s |' % (code, per_code[code], len(by_code[code]), meaning))
    for code in sorted(per_code):
        if code not in CODE_ORDER:
            L.append('| `%s` | %d | %d | |' % (code, per_code[code], len(by_code[code])))
    L.append('')
    L.append('## Units skipped, by reason\n')
    L.append('| Reason | Units |\n|---|---:|')
    for reason, n in a['skipped'].most_common():
        L.append('| `%s` | %d |' % (reason, n))
    L.append('')

    n = 0
    for code in [c for c, _ in CODES] + sorted(k for k in by_code if k not in CODE_ORDER):
        cs = by_code.get(code)
        if not cs:
            continue
        n += 1
        meaning = dict(CODES).get(code, '')
        L.append('## %d. `%s`\n' % (n, code))
        if meaning:
            L.append(meaning + '\n')
        for c in cs:
            ms = c['members']
            L.append('### %s - %d unit%s, best %s\n' % ('`%s`' % md(c['key'])[:200], len(ms), '' if len(ms) == 1 else 's', rank_text(c['best_rank'])))
            for m in ms[:8]:
                line = '- %s (%s) - %s' % (m['card'], rank_text(m['rank']), m['unit'])
                if m['text']:
                    line += ' - "%s"' % m['text'][:220]
                if m['detail']:
                    line += ' - %s' % m['detail'][:300]
                L.append(line)
            if len(ms) > 8:
                L.append('- and %d more' % (len(ms) - 8))
            L.append('')

    L.append('## Phrases not understood\n')
    if not a['unknown']:
        L.append('None.\n')
    else:
        L.append('The interpreter\'s vocabulary is closed on purpose; grow it deliberately.\n')
        L.append('| Cards | Phrase (after "target") | Examples |\n|---:|---|---|')
        for phrase, hits in sorted(a['unknown'].items(), key=lambda kv: (-len(kv[1]), kv[0])):
            ex = ', '.join(n for _, n in sorted(hits, key=lambda h: (h[0] is None, h[0] or 0))[:3])
            L.append('| %d | `%s` | %s |' % (len(hits), md(phrase), md(ex)))
        L.append('')
    with open(os.path.join(OUT_DIR, 'report.md'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(L))
    with open(os.path.join(OUT_DIR, 'clusters.json'), 'w', encoding='utf-8') as f:
        json.dump([{'code': c['code'], 'key': c['key'], 'units': len(c['members']), 'best_rank': c['best_rank'],
                    'members': c['members']} for c in a['clusters']], f, indent=1, ensure_ascii=False)
    return a, per_code


# ───────────────────────────── --only and --diff ─────────────────────────────

def print_record(r):
    print('%s  [%s]  edhrec %s' % (r['name'], r['typeLine'], rank_text(r.get('edhrec'))))
    for e in r.get('errors', []):
        print('   CRASH   %s: %s (%s)' % (e['stage'], e['msg'], e['where']))
    for s in r.get('skipped', []):
        print('   skipped %-28s %s  [%s]' % (s['reason'], s['unit'], s['text'][:90]))
    for u in r.get('units', []):
        print('   UNIT    %s' % unit_label(u))
        print('       text:      %s' % u.get('text', ''))
        print('       phrase:    "%s"%s' % (u.get('phrase', ''), ' (another/other)' if u.get('excludeSource') else ''))
        print('       picker:    %s%s' % (u.get('pickerKind', 'not reached'),
              '   (text: %s%s)' % (u['expectKind'], ' of %s' % u['maxTargets'] if u.get('maxTargets') else ' of %d' % len(u['targets'])) if u.get('targets')
              else '   (text: modal of modes %s)' % '+'.join(str(m['mi'] + 1) for m in u['modePair']) if u.get('modePair') else ''))
        # (A unit of several targets or two modes prints a list per pick below.)
        if u.get('modePair'):
            u = dict(u, targets=u['modePair'])
        if u.get('targets'):
            pass
        elif u.get('phraseUnknown'):
            print('       expected:  phrase not understood (%s)' % ', '.join(u['phraseUnknown']))
        else:
            print('       expected:  %s' % (', '.join(u['expected']) if u.get('expected') else 'nothing' if u.get('expected') is not None else 'n/a'))
        if u.get('targets'):
            pass
        elif u.get('blocked'):
            print('       actual:    blocked - %s' % u['blocked'])
        else:
            print('       actual:    %s' % (', '.join(u['actual']) if u.get('actual') else 'nothing' if u.get('actual') is not None else 'n/a'))
        if u.get('copyActual') is not None or u.get('copyPhraseUnknown'):
            print('       copy of:   "%s"%s' % (u.get('copyPhrase') or u.get('copyPhraseUnknown') or '',
                                          ' (read back from "%s")' % u['copyAntecedent'] if u.get('copyAntecedent') else ''))
            if u.get('copyPhraseUnknown'):
                print('                  expected:  not judged (%s)' % u['copyPhraseUnknown'])
            else:
                print('                  expected:  %s' % (', '.join(u.get('copyExpected') or []) or 'nothing'))
            print('                  actual:    %s' % (', '.join(u.get('copyActual') or []) or 'nothing'))
            if u.get('copySource'):
                print('                  chosen:    %s' % u['copySource'])
        if u.get('playersActual') is not None:
            print('       players:   text %s, site %s' % (', '.join(u.get('playersExpected', [])), ', '.join(u['playersActual'])))
        if u.get('chosenActual') is not None:
            print('       chosen:    text %s, site %s' % (', '.join(u.get('chosenExpected', [])), ', '.join(u['chosenActual'])))
        m = u.get('mixed') or {}
        c1 = u.get('check1')
        if c1:
            print('       check 1:   no target -> %s%s' % (', '.join('%s (%s)' % (x['role'], x['what']) for x in c1['noTarget']) or 'nothing changed',
                  '   [mixed subject: %s - no-target half not judged]' % ('source' if m.get('source') else 'group') if (m.get('source') or m.get('group')) else ''))
            if not u.get('targets'):
                print('                  targets tried from the %s' % c1.get('via', '?'))
            for t in c1['perTarget']:
                print('                  %-26s -> %s' % (t['target'], ', '.join('%s (%s)' % (x['role'], x['what']) for x in t['changed']) or 'nothing changed'))
        for p in u.get('picks', []):
            print('       %-10s phrase "%s"' % (p['pick'] + ':', p.get('phrase') or '(not lined up with the text)'))
            if p.get('phraseUnknown'):
                print('                  expected:  phrase not understood (%s)' % ', '.join(p['phraseUnknown']))
            else:
                print('                  expected:  %s' % (', '.join(p['expected']) if p.get('expected') else 'nothing' if p.get('expected') is not None else 'n/a'))
            print('                  actual:    %s' % ('blocked - ' + p['blocked'] if p.get('blocked') else ', '.join(p['actual']) if p.get('actual') else 'nothing' if p.get('actual') is not None else 'n/a'))
            for t in p.get('perTarget', []):
                print('                  %-26s -> %s' % (t['target'], ', '.join('%s (%s)' % (x['role'], x['what']) for x in t['changed']) or 'nothing changed'))
            if p.get('together'):
                tg = p['together']
                print('                  %-26s -> %s' % (' + '.join(tg['targets']), ', '.join('%s (%s)' % (x['role'], x['what']) for x in tg['changed']) or 'nothing changed'))
        for i in u.get('infos', []):
            print('       info:      %s %s%s' % (i['code'], '[%s] ' % i['slot'] if i.get('slot') else '', i.get('what') or ', '.join(i.get('roles', []))))
        for f in u.get('findings', []):
            print('       FINDING    %s  %s' % (f['code'], finding_detail(f)))
    print()


def unit_signatures(records):
    # Keyed by the record as well (sweep.record_keys): a card and its token can share a name and a
    # unit's text (Earthshaker Khenra), and a key without it compared only the last of them.
    sig = {}
    for rk, r in sweep.record_keys(records):
        for e in r.get('errors', []):
            sig[(r['name'], r['face'], 'whole card', rk)] = (r.get('edhrec'), ['crash: ' + e.get('msg', '')])
        for u in r.get('units', []):
            fs = sorted('%s: %s' % (f['code'], finding_detail(f)) for f in u.get('findings', []))
            sig[(r['name'], r['face'], unit_label(u) + ' | ' + u.get('text', '')[:60], rk)] = (r.get('edhrec'), fs)
    return sig


def cmd_diff(before_path):
    old, _, _ = load_raw(before_path)
    new, _, _ = load_raw(RAW)
    a, b = unit_signatures(old), unit_signatures(new)
    rows = []
    for k in set(a) | set(b):
        sa, sb = a.get(k), b.get(k)
        if sa and sb and sa[1] == sb[1]:
            continue
        rank = (sb or sa)[0]
        if sa is None:
            kind = 'new unit' if sb[1] else 'new unit, no findings'
            if not sb[1]:
                continue
        elif sb is None:
            kind = 'unit gone'
        elif not sa[1]:
            kind = 'new findings'
        elif not sb[1]:
            kind = 'resolved'
        else:
            kind = 'different'
        rows.append((rank is None, rank or 0, k, kind, sa, sb))
    rows.sort(key=lambda x: x[:3])
    record_keys = {k[3] for k in set(a) | set(b)}
    for _, _, k, kind, sa, sb in rows:
        print('%s (%s) - %s: %s' % (sweep.record_label(k[3], record_keys), rank_text((sb or sa)[0]), k[2], kind))
        for l in (sa[1] if sa else []):
            if not sb or l not in sb[1]:
                print('    - ' + l[:230])
        for l in (sb[1] if sb else []):
            if not sa or l not in sa[1]:
                print('    + ' + l[:230])
    print('%d units differ' % len(rows))
    return 0


# ───────────────────────────── main ─────────────────────────────

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--pilot', action='store_true', help='Audit only the %d best-ranked relevant cards (plus %s)' % (PILOT_SIZE, ', '.join(PILOT_ALWAYS)))
    ap.add_argument('--report', action='store_true', help='Rebuild the report from the last run without re-auditing')
    ap.add_argument('--only', nargs='+', metavar='NAME', help='Audit only these cards and print every unit')
    ap.add_argument('--limit', type=int, help='Audit only the first N cards (by name)')
    ap.add_argument('--diff', metavar='RAW', help='List units whose findings differ from a saved copy of an earlier run')
    args = ap.parse_args()

    if args.diff:
        return cmd_diff(args.diff)

    fields = sweep.CARD_FIELDS + EXTRA_FIELDS
    if args.only:
        cards, _ = sweep.load_cards(only=set(args.only), fields=fields)
        records, keywords = run_audit([strip_extra(c) for c in cards])
        add_ranks(records, cards)
        for r in records:
            print_record(r)
        return 0

    scope = 'pilot' if args.pilot else ('first %d cards by name' % args.limit if args.limit else 'whole pool')
    if args.report:
        records, keywords, meta = load_raw()
        scope = meta.get('scope', scope)
    else:
        cards, skipped = sweep.load_cards(limit=None if args.pilot else args.limit, fields=fields)
        if args.pilot:
            cards = pilot_cards(cards)
        print('Auditing %d cards (%s)' % (len(cards), scope))
        records, keywords = run_audit([strip_extra(c) for c in cards])
        add_ranks(records, cards)
        meta = {'cards': len(cards), 'scope': scope}
        try:
            meta['cards_updated'] = json.load(open(sweep.BULK_META))['updated_at'][:10]
        except (OSError, KeyError, ValueError):
            pass
        save_raw(records, keywords, meta)
    a, per_code = write_report(records, keywords, meta, scope)
    print('%d faces, %d units audited, %d skipped, %d findings in %d clusters' % (
        a['totals']['faces'], a['totals']['units'], a['totals']['skipped'], a['totals']['findings'], len(a['clusters'])))
    print('Findings: %s' % (', '.join('%s %d' % (c, per_code[c]) for c, _ in CODES if c in per_code) or 'none'))
    print('Wrote tests/audit/report.md, tests/audit/clusters.json')
    return 0


if __name__ == '__main__':
    sys.exit(main())
