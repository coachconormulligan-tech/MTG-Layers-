/* cards-sba.js: state-based actions (CR 704). Extends Battlefield. No DOM: the renderer draws what these say.

   judgeStateBased()  what the board as it stands asks for, over every permanent, whichever player's tab is open:
                      marks: Map of permanent id -> ['legend', 'world', 'role', 'toughness', 'loyalty', 'saga', 'aura-unattached'], which the player carries out;
                      fallsOff: [{ id, message }], Auras, Equipment and Fortifications that can't stay on what they are attached to.
   syncAttached()     takes those off and returns the messages. Run as the board is drawn, as syncCombat is; never inside an evaluation. */

const ATTACHING_SUBTYPES = ['Aura', 'Equipment', 'Fortification'];
const _isAttachment = (st) => !!st && ATTACHING_SUBTYPES.some(t => (st.subtypes || []).includes(t));

const _LEGEND_RULE_RE = /(?:^|[,.;]\s+)the ["“”']legend rule["“”'] doesn['’]t apply(?: to ([^.]+?))?(?: this turn)?(?=\.|, and |$)/i;
const _LEGEND_EXACTLY_RE = /\b(?:if there are|as long as (you control)) exactly (\w+) permanents named (.+?)(?: on the battlefield)?, the ["“”']legend rule/i;

/* The exceptions to the legend rule on this board, as tests of a permanent: [(state, id) => bool]. Read off the abilities each permanent has now,
   and off a fired ability ("… doesn't apply to permanents you control this turn"). */
function _legendRuleExceptions(states) {
  const out = [];
  for (const p of Battlefield.permanents) {
    const st = states.get(p.id);
    if (!st || p.phasedOut) continue;
    const fired = p.isTriggeredAbility || p.isActivatedAbility || p.isSpell;
    if (!fired && !_isPermanent(p) && !p.isEmblem) continue;
    const ctrl = fired || p.isEmblem ? (p.controller || p.owner) : st.controller;
    for (const line of fired ? String(p.oracleText || '').split('\n') : st.abilities || []) {
      const text = String(line).trim();
      // (An activated or triggered ability says it only once it is fired.)
      if (!fired && (/^[^."“]*:\s/.test(text) || _isTriggeredSentence(text))) continue;
      const m = _LEGEND_RULE_RE.exec(text);
      if (!m) continue;
      const who = (m[1] || '').trim(), only = _LEGEND_EXACTLY_RE.exec(text);
      if (/^them$/i.test(who) && only) {
        const name = /^this (?:card|creature|permanent)$/i.test(only[3]) ? st.name : only[3];
        const those = Battlefield.permanents.filter(q => { const s = states.get(q.id); return s && !q.phasedOut && _isPermanent(q) && !!s.name && s.name === name && (!only[1] || s.controller === ctrl); }).map(q => q.id);
        if (those.length === _parseWordNumber(only[2])) out.push((s, id) => those.includes(id));
        continue;
      }
      if (!who) { out.push(() => true); continue; }
      const built = buildAppliesToFromText(who);
      if (built && built.fn) out.push(s => built.fn(s, states, ctrl, p.id));
    }
  }
  return out;
}

/* Why `what` can't stay attached to `to`, in words for the player, or null (CR 704.5m, n, p). */
function _whyFallsOff(what, to, states) {
  const wFs = states.get(what.id), fs = states.get(to.id);
  if (!wFs || !fs || what.phasedOut || to.phasedOut) return null;
  const subs = wFs.subtypes || [], types = fs.types || [], ctrl = wFs.controller || what.owner;
  const bestowed = Battlefield.getBestowTarget(what.id) === to.id;
  const isAura = subs.includes('Aura') || bestowed;
  const isEquipment = subs.includes('Equipment');
  const name = _stateName(wFs, what), toName = _stateName(fs, to);
  const off = 'It has become unattached.';
  if (!isAura && !_isAttachment(wFs)) return `"${name}" is no Aura, Equipment or Fortification any more (rule 704.5p). ${off}`;
  if ((wFs.types || []).includes('Creature') && !bestowed) return `"${name}" is a creature, and a creature can't be attached to anything (rule 704.5p). ${off}`;
  const own = _restrictionState(_pickerState(fs, to), fs, to);
  let asAura = isAura;
  if (isAura) {
    const enchant = _enchantOf(what, wFs);
    asAura = !(enchant && !enchant.types(fs)) && (!bestowed || types.includes('Creature')) && !(enchant && enchant.words && !enchant.words(own, states, ctrl))
      && !(enchant && enchant.otherAura && !_hasOtherAuraAttached(to.id, what.id, states));
  }
  if (!asAura && isEquipment) {
    if (!types.includes('Creature') && !_equipMayBeOnNonCreature(what, types)) return `"${name}" was attached to "${toName}", which is not a creature (rule 704.5n). ${off}`;
    const only = /\bcan be attached only to an? ([^.\n]+?)\.?(?:\n|$|\.)/i.exec(String(what.oracleText || ''));
    const built = only && buildAppliesToFromText('target ' + only[1].trim());
    if (built && built.fn && !built.fn(own, states, ctrl, what.id)) return `"${name}" can be attached only to a ${only[1].trim()}, and "${toName}" is not one (rule 704.5n). ${off}`;
  } else if (!asAura && isAura) return `"${name}" can't enchant "${toName}" any more (rule 704.5m). ${off}`;
  if (!isAura && !isEquipment && !types.includes('Land')) return `"${name}" was attached to "${toName}", which is not a land (rule 704.5n). ${off}`;
  // (Attachment is a continuous linkage, not a one-time effect: no timestamp bypass here.)
  const prot = _isProtectedFromSource(fs, wFs, what, to, null, (p) => _protectionKeeps(p, fs, to, wFs, what.id, states));
  if (prot) return `"${toName}" has ${_formatProtectionEntry(prot)}, so "${name}" can't stay attached to it (rule 702.16). ${off}`;
  const stop = _attachStop(fs, wFs, what.id, isAura ? 'enchanted' : 'equipped');
  if (stop && !stop.keeps) return `"${toName}" can't be ${stop.how} because of ${stop.by}. "${name}" has become unattached.`;
  return null;
}

Object.assign(Battlefield, {
  /* What an Aura, Equipment, Fortification or bestowed card is attached to: a permanent's id, or null. */
  attachedToOf(permId, states) {
    const bestow = this.getBestowTarget(permId);
    if (bestow) return bestow;
    const st = (states || this.getAllFinalStates()).get(permId), own = this.effects.filter(e => e.sourceId === permId);
    // (One that is no Equipment any more is attached until it falls off.)
    if (!_isAttachment(st) && !own.some(e => e._isEquipTargetEff && e.targetId)) return null;
    const e = own.find(e => e.scope === 'targeted' && !e.selfTarget && e.targetId);
    return e ? e.targetId : null;
  },

  judgeStateBased(states) {
    states = states || this.getAllFinalStates();
    const marks = new Map(), fallsOff = [], legends = [], worlds = [], roles = new Map();
    const mark = (id, why) => { if (!marks.has(id)) marks.set(id, []); marks.get(id).push(why); };
    let exceptions = null;
    for (const p of this.permanents) {
      const st = states.get(p.id);
      // A phased-out permanent is treated as though it doesn't exist (CR 702.26b).
      if (!st || p.phasedOut || !_isPermanent(p)) continue;
      const types = st.types || [], subs = st.subtypes || [], counters = p.counters || {};
      // (A mutate stack is one permanent, its top card's.)
      const stack = this.getStack(p.id), under = stack && stack.length >= 2 && stack[0] !== p.id;
      if (!under && (st.supertypes || []).includes('Legendary')) legends.push([p, st]);
      if (types.includes('Creature') && st.toughness != null && st.toughness <= 0
        && !(p.needsChosenForm && !p.chosenForm && !p.formChoices[0].cast)) mark(p.id, 'toughness');   // (Primal Clay, until what it enters as is chosen)
      if (types.includes('Planeswalker') && (counters.loyalty || 0) <= 0) mark(p.id, 'loyalty');
      // (By the chapter abilities it has now: none under Blood Moon or Humility, the copied card's on a copy. CR 704.5s.)
      const lastChapter = subs.includes('Saga') ? Math.max(0, ...(st.abilities || []).flatMap(_chapterNumbersOf)) : 0;
      if (lastChapter && (counters.lore || 0) >= lastChapter) mark(p.id, 'saga');
      if (!under && (st.supertypes || []).includes('World')) worlds.push(p);
      const toId = this.attachedToOf(p.id, states), to = toId && this.getPermById(toId);
      const why = to && _whyFallsOff(p, to, states);
      if (why) fallsOff.push({ id: p.id, message: why });
      else if (to && subs.includes('Role')) { const k = toId + '|' + (st.controller || p.owner); roles.set(k, [...(roles.get(k) || []), p]); }
      // (On a card in a graveyard: Animate Dead before its trigger is fired.)
      if (!why && subs.includes('Aura') && !toId && !(p._isEnchantPlayer && p._enchantedPlayerId) && !this.getGraveyardEnchant(p.id)) mark(p.id, 'aura-unattached');
    }
    // The world rule (CR 704.5k), and Roles of one player on a permanent (704.5z): only the newest stays.
    for (const p of worlds) if (worlds.some(q => q !== p && _cameBefore(p, q))) mark(p.id, 'world');
    for (const list of roles.values()) for (const p of list) if (list.some(q => q.timestamp > p.timestamp)) mark(p.id, 'role');
    // Two legendary permanents one player controls with the same name (CR 704.5j): one of the names of one is one of the names of the other
    // (Spy Kit), and one with no name shares it with nothing. An exempt one doesn't count against another either.
    const counted = legends.filter(([p, st]) => !(exceptions = exceptions || _legendRuleExceptions(states)).some(f => f(st, p.id)));
    for (const [p, st] of counted) if (counted.some(([q, s]) => q !== p && s.controller === st.controller && _statesShareName(st, s))) mark(p.id, 'legend');
    return { marks, fallsOff };
  },

  syncAttached() {
    const messages = [];
    for (let i = 0; i < 20; i++) {   // (One falling off can make the next one fall.)
      const { fallsOff } = this.judgeStateBased();
      if (!fallsOff.length) break;
      for (const { id, message } of fallsOff) {
        this.unattach(id);
        messages.push(message);
      }
    }
    return messages;
  },
});
