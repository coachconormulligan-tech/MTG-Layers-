/* ─── The order of a card's text box ───
   Where an ability a permanent has gained stands among its own, as a printed card would have it (Conor, 2026-12-29: Purphoros's haste belongs beside
   his indestructible, not under his activated ability). No rule gives the order; it is counted off the printed cards. Of 954 lines of two or more of
   the keywords below, on cards since 2015, 940 have them in the order of _KEYWORD_ORDER. From the top a card prints: what is read as it is cast
   (Flash, devoid, "This spell costs …", Enchant), its keywords, its static abilities, its triggered ones, its mana abilities, its other activated
   ones, then the keywords that stand at the foot (Equip, Crew, Cycling, Persist, Partner) and "… can be your commander". What is gained stands
   with the card's own lines of its kind, a loyalty ability by its cost: from plus to minus, as 331 of the 335 planeswalkers with two or more
   print them. The card's own lines are never moved. */
const _KEYWORD_ORDER = ['defender', 'flying', 'first strike', 'double strike', 'reach', 'vigilance', 'menace', 'trample', 'deathtouch', 'lifelink',
  'hexproof', 'shroud', 'indestructible', 'ward', 'haste', 'protection', 'prowess'];
const _HEAD_KEYWORD_RE = /^(?:flash|enchant|devoid|changeling|convoke|delve|improvise|affinity|assist|bargain|(?:multi)?kicker|offspring|squad|mutate|bestow|prototype|emerge|surge|spectacle|prowl|sneak|web-slinging|(?:commander )?ninjutsu|level up|more than meets the eye|living (?:metal|weapon)|for mirrodin!|job select)(?![\w'-])/i;
const _FOOT_KEYWORD_RE = /^(?:equip|reconfigure|fortify|crew|saddle|(?:[a-z]+ )?[a-z]*cycling|afterlife|blitz|choose a background|craft|dash|daybound|nightbound|disguise|disturb|doctor's companion|dredge|embalm|encore|escape|eternalize|evoke|flashback|foretell|madness|mayhem|(?:mega)?morph|partner|persist|plot|recover|reinforce|retrace|scavenge|soulshift|suspend|(?:totem|umbra) armor|transfigure|transmute|undying|unearth|warp)(?![\w'-])/i;
const _TEXT_PLACE = { head: 0, keyword: 1, static: 2, triggered: 3, mana: 4, activated: 5, foot: 6, symbol: 7 };

// A line of keywords that others may join: "Flying, haste", "Ward {2}"; not "Ward—Pay 3 life." nor a station line "4+ | Flying".
const _isKeywordLine = (line) => !/[.:"—|]/.test(line) && (line.length <= 40 || _abilitiesOnLine(line).length > 1);
// A symbol that rules the lines after it: a level, a station threshold, a Class's level.
const _isSymbolLine = (line) => /^(?:LEVEL\b|\d+\+\s*\|)|^[^".]*: Level \d/.test(line);

// What a loyalty ability adds or takes away; null for any other line. (-X is less than most costs with a number, and no last ability.)
function _loyaltyCost(line) {
  if (!_isLoyaltyLine(line)) return null;
  const [, sign, n] = /^\[?([^\dX]?)(\d+|X)/.exec(line.trim()), by = n === 'X' ? 5 : +n;
  return !sign ? 0 : sign === '+' ? by : -by;
}

function _textPlace(line) {
  if (_isLoyaltyLine(line)) return _TEXT_PLACE.activated;
  if (/ can be your commander\.$/.test(line)) return _TEXT_PLACE.foot;
  // (A sentence about a keyword is none: "Equip abilities you activate cost {1} less to activate.")
  const keyword = !/\.$/.test(line) || /^[A-Za-z' -]+\u2014\S/.test(line);
  if (keyword && _FOOT_KEYWORD_RE.test(line)) return _TEXT_PLACE.foot;
  if (keyword && _HEAD_KEYWORD_RE.test(line)) return _TEXT_PLACE.head;
  if (/^(?:this spell\b|as an additional cost\b|cast this\b|when you cast this\b|you may cast this\b|you may [^.]* rather than pay\b)/i.test(line)) return _TEXT_PLACE.head;
  if (/^[IVX]+(?:, [IVX]+)* \u2014/.test(line)) return _TEXT_PLACE.head;   // (A Saga's keywords come after its chapters: the Summons.)
  // ("Whenever …, choose one —", "{G}: Choose one —": the dash of a trigger or after a cost is no ability word's.)
  const opens = /^(?:when|whenever|at)\b/i, text = opens.test(line) || /^[^".\u2014]*: /.test(line) ? line : _stripAbilityWord(line).trim();
  if (opens.test(text)) return _TEXT_PLACE.triggered;
  if (/^[^".]*: /.test(text)) return /: [^"]*\badds?\b/i.test(text) && !/\btarget\b/i.test(text) ? _TEXT_PLACE.mana : _TEXT_PLACE.activated;
  return keyword && _opensWithKeyword(_abilitiesOnLine(line)[0]) ? _TEXT_PLACE.keyword : _TEXT_PLACE.static;
}
// Where a keyword stands in its line; one that is not in the order comes after those that are.
function _keywordPlace(word) {
  const low = word.toLowerCase(), i = _KEYWORD_ORDER.findIndex(k => low.startsWith(k) && !/^[\w'-]/.test(low.slice(k.length)));
  return i < 0 ? _KEYWORD_ORDER.length : i;
}

/* The paragraphs of a text box: lists of { text, line, at } (at: the place of its line in `lines`), each of one ability, but for keywords, which share theirs. `lines` are the lines it shows,
   `ownLines` all those the card's own text has now (state.allPrintedAbilities). A line that is what is left of one of those ("Haste" of "Flying,
   haste") is the card's own too. */
function textBoxParagraphs(lines, ownLines) {
  const pool = [...(ownLines || [])], own = [], gained = [];
  const parts = (line) => _isKeywordLine(line) ? _abilitiesOnLine(line).map(a => a.toLowerCase()) : [];
  // (Lines that are there whole first, so that "Haste" from elsewhere takes no line's place.)
  const whole = new Set();
  lines.forEach((l, i) => { const at = pool.indexOf(l); if (at >= 0) { pool.splice(at, 1); whole.add(i); } });
  const isOwn = lines.map((l, i) => {
    if (whole.has(i)) return true;
    const words = parts(l), at = words.length ? pool.findIndex(o => { const p = parts(o); return p.length > words.length && words.every(w => p.includes(w)); }) : -1;
    if (at >= 0) pool.splice(at, 1);
    return at >= 0;
  });
  // (A modal ability and its modes are one block, and go together, whatever its header says.)
  const entries = [];
  for (const [line, below] of _abilityEntries(lines)) {
    if (/^\s*\u2022/.test(line) && entries.length) entries[entries.length - 1][1].push(line, ...below);
    else entries.push([line, [...below]]);
  }
  let i = 0, under = false;
  for (const [line, below] of entries) {
    const block = { place: _textPlace(line), paras: [line, ...below].map((l, k) => (_isKeywordLine(l) && l === line ? _abilitiesOnLine(l) : [l]).map(text => ({ text, line: l, at: i + k }))) };
    if (isOwn[i]) {
      under = under || _isSymbolLine(line);
      if (under) block.place = _TEXT_PLACE.symbol;
      own.push(block);
    } else gained.push(block);
    i += 1 + below.length;
  }
  // (A keyword with a mana cost has a line of its own, but for ward.)
  const shared = (b) => b.place === _TEXT_PLACE.keyword && _isKeywordLine(b.paras[0][0].line) && !/\{/.test(b.paras[0][0].line.replace(/\bward \{[^,]*/i, ''));
  const wordPlace = (b) => shared(b) ? _keywordPlace(b.paras[0][0].text) : 0;
  const out = own;
  for (const g of gained.map((b, n) => ({ b, n })).sort((x, y) => x.b.place - y.b.place || wordPlace(x.b) - wordPlace(y.b) || x.n - y.n).map(x => x.b)) {
    if (shared(g)) {
      const at = wordPlace(g), lists = out.filter((b, i) => shared(b) && (b.paras[0].some(w => _keywordPlace(w.text) < _KEYWORD_ORDER.length) || out.slice(0, i).every(o => o.place <= _TEXT_PLACE.keyword)));
      // (Of "Flying" and "Prowess" on two lines, haste joins the first; it joins no lone "Modular 1" under the abilities.)
      const list = lists.filter(b => b.paras[0].some(w => _keywordPlace(w.text) <= at)).pop() || lists[0];
      if (list) {
        const words = list.paras[0];
        let k = words.length;
        while (k > 0 && _keywordPlace(words[k - 1].text) > at) k--;
        words.splice(k, 0, ...g.paras[0]);
        continue;
      }
    }
    // Triggered and activated abilities stand with the card's own of their kind. Else, and where there are none, under the last line that comes
    // before it, or on top. A line of keywords goes above "Ward—Pay 3 life."
    const most = shared(g) ? _TEXT_PLACE.head : g.place, cost = _loyaltyCost(g.paras[0][0].line), costOf = (b) => _loyaltyCost(b.paras[0][0].line);
    let k = out.length;
    while (k > 0 && out[k - 1].place > most) k--;
    if ([_TEXT_PLACE.triggered, _TEXT_PLACE.mana, _TEXT_PLACE.activated].includes(g.place)) {
      const kin = out.findLastIndex(b => b.place === g.place);
      if (kin >= 0) k = kin + 1;
    }
    if (cost !== null && out.some(b => costOf(b) !== null)) {
      const next = out.findIndex(b => costOf(b) !== null && costOf(b) < cost);
      k = next >= 0 ? next : out.findLastIndex(b => costOf(b) !== null) + 1;
    }
    out.splice(k, 0, g);
  }
  return out.flatMap(b => b.paras);
}
/* The same order for a list with a line to each of `lines` (the inspector's): their places, in the order they are written. */
function textBoxOrder(lines, ownLines) {
  return [...new Set(textBoxParagraphs(lines, ownLines).flat().map(w => w.at))];
}

// The lines a card shows: its abilities, and each line under a condition ("This creature gets +1/+2 as long as you
// control a Forest"), which is part of its text whether or not the condition holds (state.abilities leaves it out).
function _abilityLinesOnCard(p, fs) {
  const under = fs.conditionalAbilityIndices;
  if (!under || !under.size || p.isFaceDown || fs.allAbilitiesRemoved || fs.abilitiesRemovedBy305_7) return fs.abilities || [];
  const left = [...(fs.abilities || [])], lines = [];
  (fs.allPrintedAbilities || []).forEach((line, i) => {
    const at = under.has(i) ? -1 : left.indexOf(line);
    if (at >= 0) left.splice(at, 1);
    if (under.has(i) || at >= 0) lines.push(line);
  });
  return lines.concat(left);
}
