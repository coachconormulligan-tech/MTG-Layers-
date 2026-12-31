/* ─── The card's own words for an effect ───
   What an opened layer says of an effect is the sentence the card prints, not one put together from what the parser read.
   effectWords(effect, states): that sentence, or null for an effect no printed sentence makes (a counter, a sticker, a rule), which keeps its
   own description. The line is the effect's own (_tellLines) where that is known; the sentence is the one that calls for the effect's layer and
   says what it does. One that points back ("It gains …", "If you do, …") comes with the sentence before it. */
const _LAYER_WORDS = {
  1: /\bcop(?:y|ies)\b|\bmutate/i,
  2: /\bcontrols?\b/i,
  3: /\btext\b|\bnames?\b|\bnamed\b|\bword\b|\bloses all\b/i,
  4: /\b(?:is|are|it's|they're|becomes?|be)\b|\btypes?\b|\bchangeling\b|\bbestow/i,
  5: /\b(?:white|blue|black|red|green|colou?rs?|colorless|devoid)\b/i,
  6: /\b(?:gains?|has|have|loses?|lose|can't|goad|suspect|detain|attacks?|blocks?|untap|must)\b|"/i,
  7: /\d+\/[+-]?\d+|[+-][XY\d]+\/[+-][XY\d]+|\b(?:power|toughness|switch|double|triple)\b/i,
};
const _COLOR_NAMES = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };

/* What an effect gives, as words its sentence must hold (any one): [] when nothing in it can be named. */
function _effectTokens(e) {
  const p = e.params || {}, out = [];
  const say = (...w) => { for (const x of w) if (x) out.push(String(x).toLowerCase().replace(/[.,]$/, '')); };
  if (e.type === EFFECT_TYPE.MODIFY_PT || e.type === EFFECT_TYPE.SET_PT) {
    const [a, b] = [p.basePower !== undefined ? p.basePower : p.power, p.baseToughness !== undefined ? p.baseToughness : p.toughness];
    if (e.type === EFFECT_TYPE.SET_PT) say(`${a}/${b}`, `base power ${a}`, `base toughness ${b}`);
    else { const s = (n, other) => (n > 0 || (n === 0 && other >= 0) ? '+' : '-') + Math.abs(n); const pt = `${s(a, b)}/${s(b, a)}`; say(pt, `get ${pt}`, `gets ${pt}`); }
  }
  if (e.type === EFFECT_TYPE.CONTROL) say('gain control', 'gains control', 'exchange control');
  if (p.addAllCreatureTypes || p.gainsAllCreatureTypes || /every creature type/.test(e.desc || '')) say('changeling', 'every creature type', 'all creature types');
  say(...((e.desc || '').match(/\b(?:goaded|suspected|detained)\b/g) || []));
  if (/^The Army you amassed\b/.test(e.desc || '')) say('amass');
  if (p.forEachDesc) say(p.forEachDesc);
  if (p.variantsFromExile) say(...(String(e.desc).match(/\b(?:hexproof|protection|landwalk)\b/i) || []));
  for (const a of [p.ability, ...(p.replaceWith || []), ...(p.abilities || [])]) if (typeof a === 'string') say(a);
  say(...(p.types || []), ...(p.subtypes || []), ...(p.supertypes || []), ...(p.colors || []).map(c => _COLOR_NAMES[c] || c), p.name, p.counterType);
  return out;
}

function _sentenceScore(s, e) {
  const low = s.toLowerCase(), has = (w) => low.includes(w) || (w.length > 3 && low.includes(w.replace(/(?:y|e|f|fe)$/, '')));
  // (A rule is told by its own words, not by whom it is about: Nowhere to Run has two of the same creatures.)
  const rule = (e.params || {}).traitOnly && !/^(?:goaded|suspected|detained)\b/i.test(e.params.ability || '') && /\s\S+\s/.test(e.params.ability) && e.params.ability;
  const words = (rule || (e.desc || '').split(' Applies to: ')[0]).toLowerCase().replace(/[^a-z0-9+/'-]+/g, ' ').split(' ').filter(w => w.length > 2 || /\d/.test(w));
  const re = _LAYER_WORDS[parseInt(e.layer, 10)];
  return (re && re.test(s) ? 3 : 0) + _effectTokens(e).filter(has).length * 6 + (words.length ? (rule ? 6 : 3) * new Set(words.filter(has)).size / new Set(words).size : 0);
}

/* A keyword that does it, by what the site says of the effect. */
const _MEANT_BY = [
  [/\bearthbend/i, /^Target land (?:are a 0\/0|have base P\/T 0\/0|gains Haste)/],
  [/\bawaken \d/i, /^Target land (?:are a 0\/0|have base P\/T 0\/0|gains Haste)/],
  [/\bassimilate\b/i, /are (?:also an? artifact|also artifacts|an? Borg)\b|become/i],
  [/^living metal\b/im, /are also an? (?:artifact )?creature/],
  [/^changeling\b/im, /^Changeling\b/],
];
const _POINTS_BACK = /^(?:it|its|it's|they|they're|those|that|these|he|she|him|her|the chosen|if you do|when you do|otherwise|if (?:it|that|you)\b|each of (?:them|those)|then|the same is true)\b|^(?:goad|tap|untap|suspect|detain) (?:it|them|those|that)\b|\b(?:gains?|loses?) that ability\b/i;

function effectWords(effect, states) {
  if (effect._outlivesText) return null;   // (Bestowed, or attached by reconfigure: a rule does it, not a sentence of the card.)
  const at = _wordsOf(effect, states);
  // (Its cost goes, but not that of an ability it gives itself: "Solved — {1}{B}, Sacrifice this Case: Search …".)
  const start = (t) => _stripAbilityWord(String(t || '')).replace(/\bthis \w+/gi, 'this').toLowerCase().slice(0, 25), given = String((effect.params || {}).ability || '');
  if (at && /^[^"]*: /.test(given) && start(at.sentences[at.from]) === start(given)) return at.sentences.slice(at.from, (at.to || at.i) + 1).join(' ');
  return at && at.sentences.slice(at.from, (at.to || at.i) + 1).join(' ').replace(/^[^"\u201c.]*?(?:\{[^}]+\}|\b(?:sacrifice|discard|exile|pay|tap|remove)\b)[^"\u201c.]*?: (?=[A-Z])/i, '');
}
/* Where that sentence is: { line (its place among the text's lines), sentences (of that line), from, i }. */
function _wordsOf(effect, states) {
  const said = effect.desc || '';
  // (The part of a level or a station symbol, and what a keyword means, are said in the site's words: no sentence does.)
  if (/^(?:Station \d+\+|LEVEL \d+[^:]*|Unleash): /i.test(said)) return null;
  const perm = Battlefield.getPermById(effect.sourceId);
  if (!perm || effect._isCounterEffect || effect._isEquipTargetEff || effect._isAttachHolder || (effect._isStickerEffect && !effect._stickerStatic)) return null;
  const st = states && states.get(effect.sourceId);
  // A fired ability by its whole printed text; a permanent by the text it had as this was read, else by the one it has now.
  // (A text changed in layer 3 is the one its later effects were read from: a Mind Bent "Islandwalk".)
  const now = st && (st.stackPart && !st.fullTextFromZone ? st.stackPart.text : st.oracleText);
  const texts = perm.abilitySourceId ? [perm.abilityFullText, perm.oracleText]
    : [...(st && st.oracleTextModified && parseInt(effect.layer, 10) > 3 ? [now] : []), perm._copied ? perm._copied.card.oracleText : perm.oracleText, now];
  for (const text of texts) {
    if (!text) continue;
    const lines = _stripReminderText(text).split('\n');
    const modes = lines.filter(l => /^(?:\u2022|\+ ?\{)/.test(l));
    // (What every mode does is said before them: "… gains "When this creature dies, …" and has the chosen base power and toughness", Vincent's Limit Break.)
    const mode = effect.modalModeIndex !== undefined && modes[effect.modalModeIndex], names = (l) => _effectTokens(effect).some(w => l.toLowerCase().includes(w));
    const before = mode && !names(mode) ? lines.filter(l => !modes.includes(l) && names(l)) : [];
    const only = mode ? (before.length ? before : [mode])
      : typeof effect._line === 'number' && !(effect.params || {}).variantsFromExile && lines[effect._line] && !perm.abilitySourceId ? [lines[effect._line]] : lines;
    const keyword = _MEANT_BY.find(([re, means]) => means.test(said) && re.test(text));
    let best = null;
    for (const line of only) {
      const sentences = _splitSentencesOutsideQuotes(line.replace(/^(?:\u2022 ?|\+ ?(?:\{[^}]+\})+ (?:\u2014 )?)/, ''));
      sentences.forEach((s, i) => { const n = _sentenceScore(s, effect) + (keyword && keyword[0].test(s) ? 20 : 0); if (!best || n > best.n) best = { n, sentences, i, line }; });
    }
    // (An ability of several sentences, given by "Solved \u2014 \u2026": all of it.)
    const given = String((effect.params || {}).ability || '');
    const plain = (t) => t.replace(/\bthis \w+/gi, 'this').toLowerCase();
    if (best && given.length > 30 && /\. \S/.test(given) && plain(best.line).includes(plain(given.replace(/^"|"$/g, '')))) return { ...best, i: best.sentences.length - 1, from: 0, line: lines.indexOf(best.line) };
    // (Its own line, where that is one sentence: "Dash {1}{R}" gives haste.)
    if (!best || (best.n < 3 && !(only.length === 1 && best.sentences.length === 1))) continue;
    // (Its own line, and no word of what it gives in it: "Suspend X\u2014{X}{3}{U}. X can't be 0.".)
    if (only !== lines && only.length === 1 && best.n < 4 && best.sentences.length > 1 && !_effectTokens(effect).some(w => best.line.toLowerCase().includes(w))) best.i = 0;
    let from = best.i;
    while (from > 0 && _POINTS_BACK.test(_stripAbilityWord(best.sentences[from]))) from--;
    // ("The same is true for first strike, haste, …" gives the others: Odric, Lunarch Marshal.)
    const next = best.sentences[best.i + 1] || '';
    const to = /^the same is true (?:for|of)\b/i.test(next) && !_effectTokens(effect).some(w => best.sentences[best.i].toLowerCase().includes(w)) ? best.i + 1 : best.i;
    return { ...best, from, to, line: lines.indexOf(best.line) };
  }
  return null;
}

/* ─── Which of those words do it ───
   causeSpans(text, effects): the parts of the sentence that make these effects of one layer, as [from, to] pairs: of "becomes a 4/4 green Lizard
   creature" the "4/4" in layer 7, "green" in layer 5, "Lizard creature" in layer 4. What an effect gives is looked for by name (_effectTokens),
   after the verb, as "Enchanted creature is an artifact creature" names whom it is about first; else by how its layer is worded. */
const _VERB = /\b(?:is|are|it's|they're|becomes?|be|gains?|has|have|gets?|loses?|isn't|aren't|enters?|can't|don't|doesn't|must|attacks?|blocks?|switch|double|triple)\b/i;
const _CAUSE_WORDS = {
  1: [/\b(?:cop(?:y|ies) of|copies|copy)\b(?:(?! until | and (?:gains?|has|have) )[^.,"])*/i, /\bmutate\b[^.,"]*/i],
  2: [/\b(?:gains?|exchanges?|have|has|keeps?|under)\b[^.,"]*?\bcontrol\b(?: of)?/i, /\bcontrols?\b/i],
  3: [/\b(?:text(?: box(?:es)?)?|loses? (?:its|their) names?|named [^.,"]*|names?)\b/i],
  4: [/\b(?:loses?|isn't|aren't|is no longer|are no longer|not)\b[^.,"]*\b(?:types?|creatures?|artifacts?|lands?|legendary|enchantments?|planeswalkers?)\b/i,
    /\b(?:every|all|each|other|the chosen|that|chosen|their|its|card|creature|land)\b[^.,"]{0,40}\btypes?(?: of your choice)?\b/i, /\bchangeling\b|\bbestow\b/i, /\btypes?\b/i],
  5: [/\b(?:all colors|colorless|devoid|(?:the |that |every |each )?(?:chosen )?colors?(?: or colors)?(?: of (?:your|their) choice)?)\b/i],
  6: [/\b(?:loses?|has|have) (?:all|no|its|their|other)\b[^.,"]*\babilit(?:y|ies)\b/i, /\bcan't have or gain\b[^."]*/i, /"[^"]*"/, /\bloses? [^.,"]*/i,
    /\b(?:can't|must|doesn't|don't|attacks?|blocks?|goad(?:ed)?|suspect(?:ed)?|detain(?:ed)?)\b[^.,"]*/i, /\b(?:has|have|gains?)\b[^.,"]*/i],
  7: [/[+-][\dXYZ]+\/[+-][\dXYZ]+/, /(?:^|\s)[\dXYZ*]+\/[\dXYZ*]+(?![\w/])/, /\bbase power(?: and(?: base)? toughness)?[^.,"]*/i, /\bbase toughness[^.,"]*/i,
    /\b(?:switch|double|triple|exchange)\b[^.,"]*\b(?:power|toughness)\b(?: and toughness)?/i, /\b(?:power and toughness|power|toughness)\b[^."]*?\b(?:equal to|is|are|becomes?)\b[^."]*/i, /\b(?:power|toughness)\b/i],
};
const _asWritten = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// (A keyword that does it, and no sentence: "Dash {1}{R}", "Impending 4—{1}{G}{G}", "II — Earthbend X".)
const _CAUSE_KEYWORD = /^(?:[^—"]* — )?([a-z]+(?: [a-z]+)*)/i;

function causeSpans(text, effects) {
  const spans = [], open = text.replace(/"[^"]*"/g, q => '"' + '\u0001'.repeat(Math.max(0, q.length - 2)) + '"');   // (what it says outside quotes)
  const lead = (/^(?:as long as|if|during|until|when|whenever|at|while|for as long as)\b[^,"]*, */i.exec(open) || [''])[0].length;
  const verb = _VERB.exec(open.slice(lead)), after = verb ? lead + verb.index : lead;
  // The first place of a word (in any of its forms) at or after `at`, outside quotes; inside one if it is nowhere else.
  const find = (forms, at, only) => {
    const re = new RegExp(`(?<![\\w'/+-])(?:${forms.map(_asWritten).join('|')})(?![\\w/]|'(?!s\\b)| types?\\b)`, 'gi');
    for (const [where, from] of [[open, at], [open, lead], [text, lead], [text, 0]].slice(0, only ? 1 : 4)) {
      re.lastIndex = from;
      const m = re.exec(where);
      if (m) return [m.index, m.index + m[0].length];
    }
    return null;
  };
  for (const e of effects) {
    const p = e.params || {}, layer = parseInt(e.layer, 10), found = [];
    const say = (words, forms = (w) => [w], only) => { for (const w of words) { const at = w && find(forms(String(w)), after, only); if (at) found.push(at); } };
    // (A type that only names whom it is about is not what does it: "Enchanted land is a Forest".)
    if (layer === 4) say([...(p.supertypes || []), ...(p.types || []), ...(p.addTypes || []), ...(p.subtypes || [])], w => [pluralizeCreatureType(w), w + 'es', w + 's', w].filter(Boolean), true);
    else if (layer === 5) say((p.colors || []).map(c => _COLOR_NAMES[c] || c));
    else if (layer === 6) {
      for (const a of [p.ability, ...(p.replaceWith || []), ...(p.specificAbilities || [])]) {
        if (typeof a !== 'string') continue;
        const at = find([a.replace(/^"|"$/g, '').replace(/\.$/, '')], after);
        if (at) { const quoted = text[at[0] - 1] === '"' && /^\.?"/.test(text.slice(at[1])); found.push(quoted ? [at[0] - 1, text.indexOf('"', at[1]) + 1] : at); continue; }
        // (A quoted ability reads "this card" where the card has its own word: the quote that shares the most with it.)
        const words = new Set(a.toLowerCase().match(/[a-z]{3,}|\d+/g) || []);
        let best = null;
        if (words.size > 3) for (const q of text.matchAll(/"[^"]*"/g)) {
          const n = (q[0].toLowerCase().match(/[a-z]{3,}|\d+/g) || []).filter(w => words.has(w)).length;
          if (n > words.size / 2 && (!best || n > best.n)) best = { n, at: [q.index, q.index + q[0].length] };
        }
        // ("Protection from black and from red", "ward {2}": by its first word, with the quality.)
        const [, kind, of] = /^(protection|hexproof) (from .+)$/i.exec(a) || [];
        const part = best ? best.at : kind ? find([of, kind], after) : words.size <= 3 && /^[a-z]+/i.test(a) && !p.traitOnly ? find([a.match(/^[a-z]+(?: strike)?/i)[0]], after) : null;
        if (part) found.push(part);
      }
      // ("Has indestructible, and it loses all other abilities": both.)
      const loses = e.type === EFFECT_TYPE.REMOVE_ABILITIES && found.length && !(p.specificAbilities || []).length && _CAUSE_WORDS[6][0].exec(open);
      if (loses) found.push([loses.index, loses.index + loses[0].length]);
    } else if (layer === 7 && (e.type === EFFECT_TYPE.MODIFY_PT || e.type === EFFECT_TYPE.SET_PT)) {
      const pt = _effectTokens(e).find(t => /^[+-]?[\dxyz]+\/[+-]?[\dxyz]+$/i.test(t)), at = pt && find([pt], after);
      if (at) found.push(at);
    }
    if (!found.length) for (const re of _CAUSE_WORDS[layer] || []) {
      const from = layer === 6 || layer === 7 ? lead : after;
      let m = re.exec(open.slice(from)), base = from;
      if (!m) { m = re.exec(open); base = 0; }
      if (!m) { m = re.exec(text); base = 0; }
      if (!m) continue;
      const pad = m[0].length - m[0].trimStart().length;
      found.push([base + m.index + pad, base + m.index + m[0].trimEnd().length]);
      break;
    }
    const keyword = !found.length && _CAUSE_KEYWORD.exec(text);
    if (keyword) found.push([keyword[0].length - keyword[1].length, keyword[0].length]);
    spans.push(...found);
  }
  // Those that touch, or with only a space between ("artifact creature"), are one.
  const out = [];
  for (const s of spans.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = out[out.length - 1];
    if (last && (s[0] <= last[1] || /^\s+$/.test(text.slice(last[1], s[0])))) last[1] = Math.max(last[1], s[1]);
    else out.push([...s]);
  }
  return out;
}
