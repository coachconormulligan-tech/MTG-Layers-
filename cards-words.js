/* ─── The card's own words for an effect ───
   What an opened layer says of an effect is the sentence the card prints, not one put together from what the parser read (Conor, 2026-12-26).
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
