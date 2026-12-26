/* "Whenever this creature attacks, it gets …", "{1}, Sacrifice …: It gains …": where the condition or cost names the card itself and no other permanent,
   "it" is the card (CR 608.2k): no list is offered and the card itself changes, never another. Read from the words, not asked of the parser. */
const _OTHER_NOUN = /\b(?:a|an|another|one or more|each|any|enchanted|equipped|\w+ or more|that|target|two|three|untapped|tapped|other) (?:[a-z'-]+,? )*?(?:creatures?|permanents?|artifacts?|enchantments?|lands?|planeswalkers?|tokens?|vehicles?|equipments?|auras?|spells?|cards?)\b/i;
function probe(card, fi, out) {
  if (isSpellFace(card, fi)) return;
  for (const u of unitsOf(card, fi)) {
    witnessBoard = true;
    const { src, row } = fireUnit(card, fi, u, 'player_0'); if (!row) continue;
    const st0 = Battlefield.getAllFinalStates().get(src.id);
    const list = u.kind === 'trigger' ? Battlefield.triggersOf(src.id, st0.abilities) : Battlefield.extractActivatedAbilities(st0.abilities);
    const a = list.find(x => x.index === u.index); if (!a) continue;
    const full = String(a.fullText || '').split('\n')[0].replace(/["“][^"”]*["”]/g, '""'), text = String(u.text).replace(/["“][^"”]*["”]/g, '""').replace(/\([^)]*\)/g, '');
    if (/\btargets?\b|\bchoose|\bchosen|\bcop(?:y|ies)\b|\bcreates?\b|\battach|\bonto the battlefield\b|\breturn|\breveal|\bexile|\bconjure|\bmanifest|\bcloak\b/i.test(text)) continue;
    const at = text.search(/(?<!\bwith |\bon |\bturn )\b(?:it|he|she|they)(?:'s)? (?:gets?|gains?|has|becomes?|loses?|is|can't|doesn't)\b/i); if (at < 0) continue;
    const head = u.kind === 'trigger' ? full.split(',')[0] : full.split(/: (?=[A-Z"])/)[0];
    if (!/\bthis [a-z]+\b/i.test(head) || _OTHER_NOUN.test(head.replace(/\b(?:sacrifice|tap|discard|exile)\b[^,]*/gi, '').replace(/\bthis [a-z]+\b/gi, '')) || _OTHER_NOUN.test(text.slice(0, at).replace(/^if [^,]*,/i, ''))) continue;
    const l = listsOf(row, 'player_0', src.id);
    if (l.kind !== 'none') out({ w: 'offers a list', a: (a.fullText || '').slice(0, 260), b: ' ## ' + l.kind + ' ' + l.lists.length + (l.names.some(n => !n.includes('src')) ? ' without the card' : '') });
    const aim = Battlefield.effects.filter(e => e.sourceId === row.id && !e.disabled && e.scope === 'targeted' && !e.selfTarget && e.targetId !== src.id);
    if (aim.length && l.kind === 'none') out({ w: 'reaches nobody', a: (a.fullText || '').slice(0, 260) });
  }
}
