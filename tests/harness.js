/* Headless regression harness for the Layer Inspector.
   Runs under macOS's built-in JavaScriptCore shell (jsc) or Node — no DOM, no network.
   Driven by tests/run.py; not loaded by index.html.

   Usage:  <engine> tests/harness.js -- <scripts.json> <fixture.json> [<fixture.json> ...]
   Output: one line per fixture, prefixed "@@RESULT ", holding { path, actual } or { path, error }.

   A fixture is { name, notes, board, expected } where `board` is Battlefield.serialize()
   output (the same JSON the site's Download button writes). The harness restores the
   board through the real add pipeline and emits a compact, wording-independent summary. */

/* ─── Engine shims (jsc has load/readFile/print; Node gets equivalents) ─── */
var _args;
if (typeof load === 'function' && typeof readFile === 'function') {
  _args = Array.prototype.slice.call(arguments);
} else {
  const fs = require('fs'), vm = require('vm');
  globalThis.readFile = (p) => fs.readFileSync(p, 'utf8');
  globalThis.load = (p) => vm.runInThisContext(fs.readFileSync(p, 'utf8'), { filename: p });
  globalThis.print = (...a) => console.log(...a);
  _args = process.argv.slice(2).filter(a => a !== '--');
}

/* ─── Summary ─── */
// Permanent ids come from a counter that is never reset, so the same board gets
// different ids depending on what was restored before it. Anywhere an id appears in
// the summary it is swapped for "@Name" to keep fixtures independent of run order.
function _permRef(id) {
  const p = typeof id === 'string' && /^[a-z]+_/.test(id) ? Battlefield.getPermById(id) : null;
  return p ? '@' + p.name + (p.label ? ' ' + p.label : '') : id;
}

// JSON-safe copy: functions/Maps/Sets collapse to markers, undefined drops out.
function _plain(v) {
  if (typeof v === 'function') return '[fn]';
  if (typeof v === 'string') return _permRef(v);
  if (v instanceof Map) return { '[Map]': [...v.entries()].map(_plain) };
  if (v instanceof Set) return { '[Set]': [...v].map(_plain) };
  if (Array.isArray(v)) return v.map(_plain);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) {
      if (v[k] !== undefined) o[_permRef(k)] = _plain(v[k]);
    }
    return o;
  }
  return v;
}

function _summarizeState(st) {
  const s = {
    name: st.name,
    controller: st.controller,
    supertypes: st.supertypes || [],
    types: st.types || [],
    subtypes: st.subtypes || [],
    power: st.power ?? null,
    toughness: st.toughness ?? null,
    colors: st.colors || [],
    abilities: st.abilities || [],
  };
  // Flags only recorded when set, so adding a new default-false flag to the engine
  // doesn't invalidate every fixture.
  for (const k of ['isAllCreatureTypes', 'isAllLandTypes', 'allAbilitiesRemoved', 'oracleTextModified', 'phasedOut']) {
    if (st[k]) s[k] = true;
  }
  if (st.counters && Object.keys(st.counters).length) s.counters = _plain(st.counters);
  if (st.cantHave && st.cantHave.length) s.cantHave = st.cantHave.map(e => e.ability === null ? 'abilities' : e.ability);
  if (st.cantHaveCounters && st.cantHaveCounters.length) s.cantHaveCounters = st.cantHaveCounters.map(e => e.kind);
  if (st.cantUntap && st.cantUntap.length) s.cantUntap = st.cantUntap.map(e => e.by);
  if (st.cantTurn && st.cantTurn.length) s.cantTurn = st.cantTurn.map(e => e.how + ': ' + e.by);
  if (st.traits && st.traits.length) s.traits = st.traits.slice();
  return s;
}

// What the site's fire-time check (triggerIf, as fireTriggeredAbility calls it)
// says now of each trigger that opens "if [condition],": true, false or null (not read). Kept
// out of the summary, so no fixture records it; "triggerCondition" asserts read it.
function triggerConditions() {
  const finalStates = Battlefield.getAllFinalStates();
  const out = [];
  for (const p of Battlefield.permanents) {
    const st = finalStates.get(p.id);
    if (p.isManualEffect || !st) continue;
    for (const t of Battlefield.extractTriggeredAbilities(st.abilities || [])) {
      const cond = triggerIf(p.id, t.fullText, finalStates);
      if (cond) out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), trigger: t.index, condition: cond.words, result: cond.holds });
    }
  }
  return out;
}

// Every card in a graveyard, in exile or in a command zone as the inspector's Details pop-up
// evaluates it (computeZoneCardState, with its owner as "you"), and every permanent's
// characteristic-defining lines (state.cdaAbilities, the inspector's label). Kept out of the
// summary like triggerConditions; "zoneCard", "cdaAbilities", "triggers" and "activated" asserts read them.
function zoneCardStates() {
  const out = [];
  const add = (card, zone, owner) => {
    const r = computeZoneCardState(card, zone, owner);
    if (r && r.final) out.push({ name: card.name, zone, owner, final: _summarizeState(r.final), cdaAbilities: (r.final.cdaAbilities || []).slice() });
  };
  for (const pl of Battlefield.players) {
    for (const card of pl.graveyard || []) add(card, 'graveyard', pl.id);
    for (const c of pl.commanders || []) if (!c.linkedPermId) add(c.card, 'commander', pl.id);
  }
  for (const e of Battlefield.exile || []) add(e.card, 'exile', e.owner);
  return out;
}
function cdaAbilityLists() {
  const finalStates = Battlefield.getAllFinalStates();
  return Battlefield.permanents.filter(p => !p.isManualEffect && finalStates.get(p.id))
    .map(p => {
      const fs = finalStates.get(p.id);
      // The triggers its Trigger buttons offer (ui-abilities.js reads the final state's
      // abilities the same way), by the text each one fires; a "triggers" assert reads them.
      let triggers = [];
      try { triggers = Battlefield.triggersOf(p.id, fs.abilities).map(t => String(t.effectText || '').replace(/^./, c => c.toUpperCase())); } catch (e) { /* none */ }
      // And its Activate buttons, a modal ability by the text of each mode ("activated" asserts).
      let activated = [];
      try { activated = Battlefield.extractActivatedAbilities(fs.abilities || []).flatMap(a => a.options || [a.effectText]).map(t => String(t || '').replace(/^./, c => c.toUpperCase())); } catch (e) { /* none */ }
      return { perm: p.name + (p.label ? ' ' + p.label : ''), abilities: (fs.cdaAbilities || []).slice(), triggers, activated };
    });
}

// Which counters each player can't get (Battlefield.playerCounterStop, read by the game-state panel).
// Kept out of the summary; "playerCantGet" asserts read it.
function playerCounterStops() {
  return Battlefield.players.map(pl => ({ player: pl.name,
    kinds: ['poison', 'experience'].filter(k => Battlefield.playerCounterStop(pl.id, k)) }));
}

// The fired abilities whose {Q} cost could not be paid, by name, with what stopped it (_costUnpaid,
// said on the ability's row). Kept out of the summary; "costUnpaid" asserts read it.
function unpaidCosts() {
  return Battlefield.permanents.filter(p => p._costUnpaid).map(p => ({ perm: p.name, by: p._costUnpaid.by }));
}

// What each spell's or ability's row says of a "for as long as …" effect that is over (cards-durations.js), and whether the row is
// dimmed. Kept out of the summary; "ended" asserts read them.
function endedDurations() {
  return Battlefield.permanents.map(p => ({ p, n: Battlefield.durationNotes(p.id) })).filter(x => x.n)
    .map(({ p, n }) => ({ perm: p.name, lines: n.lines, over: n.over }));
}

// What the row of each permanent asks it to choose, the value chosen, what a copy's row says was never chosen, and the Class level
// it shows (cards-copies.js). Kept out of the summary; "choices" asserts read them. And its lines under a condition, as the inspector
// dims them or not ("conditional" asserts); listed: also among its abilities, there or in the box
// of any layer, which none should be.
function choiceRows() {
  const conditional = (p) => {
    const { final: s, layers = [] } = (!p.isManualEffect && evaluatePermanent(p, Battlefield.permanents, Battlefield.effects, p.id)) || {};
    return [...(s && s.conditionalAbilityIndices) || []].map(i => ({ text: s.allPrintedAbilities[i], met: !!(s.conditionalAbilitiesMet && s.conditionalAbilitiesMet.has(i)),
      listed: [s, ...layers.map(l => l.stateAfter)].some(x => x.abilities.includes(s.allPrintedAbilities[i])) }));
  };
  const modes = (p) => {
    if (!p.isModalSpell || !p.modalRule) return undefined;
    const l = Battlefield.modalLimit(p.id), on = Battlefield.modesPicked(p.id);
    return { most: `${l.min}-${l.budget ? l.budget + ' {P}' : l.max === Infinity ? 'any' : l.max}`, on: Object.keys(on).flatMap(m => Array(on[m]).fill(Number(m))) };
  };
  return Battlefield.permanents.map(p => ({ modes: modes(p), conditional: conditional(p), asks: Battlefield.questionsOf(p.id).map(q => q.label), perm: p.name + (p.label ? ' ' + p.label : ''),
    chosen: Object.fromEntries(FACE_CHOICE_KEYS.filter(([needs]) => p[needs]).map(([, value]) => [CHOICE_WORDS[value], p[value] || null])),
    note: Battlefield.copyChoiceNote(p.id), level: p._classLevelThresholds ? p.classLevel || 1 : null }));
}

// The inspector's change lines ("Added ability …") of each effect on each permanent, by layer. Kept
// out of the summary (they are wording); "changes" asserts read them.
function changeLogs() {
  const out = [], states = Battlefield.getAllFinalStates();
  for (const p of Battlefield.permanents) {
    if (p.isManualEffect) continue;
    const ev = evaluatePermanent(p, Battlefield.permanents, Battlefield.effects, p.id);
    for (const L of (ev && ev.layers) || []) {
      for (const a of L.applicationLog || []) {
        if (a.changes && a.changes.length) out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), layer: L.id, source: a.source, changes: a.changes, words: a.effect ? effectWords(a.effect, states) : null });
      }
    }
  }
  return out;
}

// What the rules say against something done by hand (Battlefield.againstRules): what the site says as it does it all the same. "against" asserts read it.
function againstRules(asserts) {
  return (asserts || []).filter(a => a.against).map(a => {
    const p = Battlefield.permanents.find(x => x.name + (x.label ? ' ' + x.label : '') === a.against);
    return { perm: a.against, act: a.act, what: a.what, says: p ? Battlefield.againstRules(p.id, a.act, a.what) : null };
  });
}

// What the state-based actions ask of each permanent (Battlefield.judgeStateBased): 'legend', 'toughness', …, and 'falls off'. "stateBased" asserts read it.
function stateBased() {
  const { marks, fallsOff } = Battlefield.judgeStateBased();
  return Battlefield.permanents.map(p => ({ perm: p.name + (p.label ? ' ' + p.label : ''),
    asks: [...(marks.get(p.id) || []), ...(fallsOff.some(f => f.id === p.id) ? ['falls off'] : [])] })).filter(n => n.asks.length);
}

// The "Not attached: …" note on the row of a spell or fired ability (Battlefield.attachNote). "notAttached" asserts read it.
function attachNotes() {
  return Battlefield.permanents.map(p => ({ perm: p.name + (p.label ? ' ' + p.label : ''), note: Battlefield.attachNote(p.id) || Battlefield.faceNote(p.id) })).filter(n => n.note);
}

// What the site's target picker lists now for each spell or fired ability with a single,
// multi-target or per-slot picker (cards-targeting.js, which ui-targeting.js renders from): the permanents'
// names, sorted. Kept out of the summary like triggerConditions; "targetCandidates" asserts read it.
function targetCandidateLists() {
  const finalStates = Battlefield.getAllFinalStates();
  const out = [];
  for (const p of Battlefield.permanents) {
    // An Aura on the battlefield: the single picker it is attached with ("kind": "single").
    if (!p.isManualEffect && !p.isSpell && p._auraRestriction && (p.printedSubtypes || []).includes('Aura')) {
      const r = getTargetCandidates(p.id, { kind: 'single' });
      out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), kind: 'single', candidates: r.blocked ? [] : (r.candidates || []).map(c => c.perm.name + (c.perm.label ? ' ' + c.perm.label : '')).sort() });
      continue;
    }
    const pk = getTargetPickerKind(p.id, finalStates.get(p.id));
    // Any other permanent on the battlefield with a single picker of its own: an Equipment with no
    // Equip line (Bloodthirsty Blade), whose picker says what it is attached to.
    if (!p.isManualEffect && !p.isSpell) {
      if (pk && pk.kind === 'single' && _isPermanent(p)) {
        const r = getTargetCandidates(p.id, { kind: 'single' });
        out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), kind: 'single', candidates: r.blocked ? [] : (r.candidates || []).map(c => c.perm.name + (c.perm.label ? ' ' + c.perm.label : '')).sort() });
      }
      // A permanent's "up to N" picker, one list per pick: a Saga's chapter ("For each opponent, up
      // to one target noncreature artifact they control becomes …", Welcome to . . .).
      if (pk && pk.kind === 'multi' && _isPermanent(p)) {
        const label = p.name + (p.label ? ' ' + p.label : '');
        const names = (r) => r.blocked ? [] : (r.candidates || []).map(c => c.perm.name + (c.perm.label ? ' ' + c.perm.label : '')).sort();
        out.push({ perm: label, kind: 'multi', candidates: names(getTargetCandidates(p.id, pk)) });
        for (let pick = 0; pick < pk.maxTargets; pick++) {
          out.push({ perm: label, kind: 'multi', pick, candidates: names(getTargetCandidates(p.id, { kind: 'multi', slotIndex: pick })) });
        }
      }
      // Two chapters of a Saga that each name a target (Origin of Spider-Man): one list per "slot".
      if (pk && pk.kind === 'slotted' && _isPermanent(p)) {
        const label = p.name + (p.label ? ' ' + p.label : '');
        for (let slot = 0; slot < pk.slots; slot++) out.push({ perm: label, kind: 'slotted', slot, candidates: (getTargetCandidates(p.id, { kind: 'slotted', slot }).candidates || [])
          .map(c => c.perm.name + (c.perm.label ? ' ' + c.perm.label : '')).sort() });
      }
      continue;
    }
    const listNames = (r) => r.blocked ? [] : (r.candidates || []).map(c => c.perm.name + (c.perm.label ? ' ' + c.perm.label : '')).sort();
    // A picker per target of the text ("Target creature gets +2/+0 … Up to one other target
    // creature gets +0/+2" - Rally Maneuver): one list per "slot", 0-based.
    if (pk && pk.kind === 'slotted') {
      for (let slot = 0; slot < pk.slots; slot++) {
        out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), kind: 'slotted', slot, candidates: listNames(getTargetCandidates(p.id, { kind: 'slotted', slot })) });
      }
      // ("Any number of Equipment" beside it, Beatrix: a list per pick and one more, as for a 'multi' picker.)
      for (let pick = 0; pick < (pk.many || 0); pick++) {
        out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), kind: 'multi', pick, candidates: listNames(getTargetCandidates(p.id, { kind: 'multi', slotIndex: pick })) });
      }
      continue;
    }
    // A picker per picked mode of a modal spell ("mode", 0-based), and per target of a mode of up
    // to N ("pick", 0-based): Profane Command's "Up to X target creatures gain fear".
    if (pk && pk.kind === 'modal') {
      for (const mode of pk.modes) {
        const n = (pk.modeMaxTargets || {})[mode] > 1 ? pk.modeMaxTargets[mode] : 0;
        if (!n) out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), kind: 'modal', mode, candidates: listNames(getTargetCandidates(p.id, { kind: 'modal', modeIndex: mode })) });
        for (let pick = 0; pick < n; pick++) {
          out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), kind: 'modal', mode, pick, candidates: listNames(getTargetCandidates(p.id, { kind: 'modal', modeIndex: mode, slotIndex: pick })) });
        }
      }
      continue;
    }
    if (!pk || (pk.kind !== 'single' && pk.kind !== 'multi')) continue;
    out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), kind: pk.kind, candidates: listNames(getTargetCandidates(p.id, pk)) });
    // Each of the "up to N" pickers too ("pick", 0-based), whose lists may differ: Promise of
    // Loyalty offers a player's creatures in one picker only.
    if (pk.kind === 'multi') {
      for (let pick = 0; pick < pk.maxTargets; pick++) {
        out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), kind: 'multi', pick, candidates: listNames(getTargetCandidates(p.id, { kind: 'multi', slotIndex: pick })) });
      }
    }
  }
  // A copy card's copy picker ("copy…", getCopyCandidates): "kind": "copy", the battlefield
  // permanents it offers to be copied. And the player picker of "target player / target opponent /
  // another player gains control of …" (getPlayerCandidates 'player'), of "target opponent" and of an
  // "Enchant player / opponent" Aura: "kind": "players", by name.
  for (const p of Battlefield.permanents) {
    const label = p.name + (p.label ? ' ' + p.label : '');
    const info = getEffectInfo(p.id, finalStates.get(p.id));
    const copyEff = info.hasCopyCard && Battlefield.effects.find(e => e.sourceId === p.id && e.type === EFFECT_TYPE.COPY);
    if (copyEff && !copyEff.params.copyTargetZone) {
      out.push({ perm: label, kind: 'copy', candidates: getCopyCandidates(p.id).candidates.map(c => c.perm.name + (c.perm.label ? ' ' + c.perm.label : '')).sort() });
    } else if (copyEff) {
      // A copy of a card in a graveyard or exile: the zone cards the picker lists, by card name.
      out.push({ perm: label, kind: 'copy', candidates: [...getCopyCandidates(p.id).candidates.map(c => c.perm.name), ..._gatherCopyZoneCards(copyEff, p.id).map(zc => zc.name)].sort() });
    }
    // The reference picker ("choose…", getRefCandidates): "kind": "ref", by name.
    if (p._refPick) out.push({ perm: label, kind: 'ref', candidates: getRefCandidates(p.id).map(r => r.name + (r.label ? ' ' + r.label : '')).sort() });
    // The graveyard cards a "target … card in your graveyard gains flashback" lists (getZoneCardCandidates): "kind": "zoneCard", by name.
    if (p._zoneCardTarget) out.push({ perm: label, kind: 'zoneCard', candidates: getZoneCardCandidates(p.id).map(c => c.name).sort() });
    // Soulbond's "Paired with" list (getPairCandidates): "kind": "pair", by name.
    const pairs = _isPermanent(p) ? getPairCandidates(p.id) : [];
    if (pairs.length) out.push({ perm: label, kind: 'pair', candidates: pairs.map(r => r.name + (r.label ? ' ' + r.label : '')).sort() });
    // The Ring-bearer list of a row that tempts (ringTemptedBy): "kind": "ring", by name.
    const tempted = ringTemptedBy(p.id);
    if (tempted) out.push({ perm: label, kind: 'ring', candidates: getRingCandidates(tempted).map(r => r.name + (r.label ? ' ' + r.label : '')).sort() });
    // (Or the "target opponent" picker, _targetsOpponentPlayer, or an Aura's enchanted-player one.)
    const playerKind = asksForPlayer(p) ? 'player' : p._targetsOpponentPlayer ? 'opponent' : p._isEnchantPlayer ? 'enchanted' : p.needsChosenPlayer ? 'chosen' : null;
    if (playerKind) {
      out.push({ perm: label, kind: 'players', candidates: getPlayerCandidates(p.id, playerKind).map(pl => pl.name).sort() });
    }
  }
  // What a card with mutate may mutate onto (getMutateCandidates): "kind": "mutate".
  for (const p of Battlefield.permanents) {
    if (p.hasMutate && _isPermanent(p)) out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), kind: 'mutate', candidates: getMutateCandidates(p.id).map(c => c.perm.name + (c.perm.label ? ' ' + c.perm.label : '')).sort() });
  }
  // The Equip / Reconfigure / Fortify pop-up's list for each such ability of a permanent
  // (getEquipCandidates): "kind": "equip", "equip" k = its k-th such ability (0-based, in text
  // order: Robe of the Archmagi's "Equip Shaman, Warlock, or Wizard {1}" is 1). A blocked list
  // (an Equipment that is a creature, CR 301.5c) is empty.
  for (const p of Battlefield.permanents) {
    if (p.isManualEffect || p.isSpell) continue;
    const fs = finalStates.get(p.id);
    const eq = Battlefield.extractActivatedAbilities((fs && fs.abilities) || []).filter(a => a.isEquip || a.isReconfigure || a.isFortify);
    eq.forEach((a, k) => {
      const r = getEquipCandidates(p.id, a.index);
      out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), kind: 'equip', equip: k, line: a.fullText,
        candidates: r.blocked ? [] : r.candidates.map(c => c.perm.name + (c.perm.label ? ' ' + c.perm.label : '')).sort() });
    });
  }
  // Who may activate an ability any player or only opponents may ("ability": its line, "ask": whether the site asks): "kind": "activators".
  for (const p of Battlefield.permanents) {
    if (p.isManualEffect || p.isSpell) continue;
    for (const a of Battlefield.extractActivatedAbilities(((finalStates.get(p.id) || {}).abilities) || [])) {
      const who = getActivators(p.id, a.fullText, finalStates);
      if (who) out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), kind: 'activators', ability: a.index, ask: who.ask, candidates: who.players.map(pl => pl.name).sort() });
    }
  }
  // The text-change pop-up's "Target Permanent" list (getTextChangeCandidates): "kind": "text".
  // ("Change the text of target spell or permanent by replacing …": Sleight of Mind, Balduvian Shaman.)
  for (const p of Battlefield.permanents) {
    if (!_textChangeEffect(p.id)) continue;
    const ce = _textChangeEffect(p.id).params.changeType;
    if (ce !== 'color_or_land' && ce !== 'color_only' && ce !== 'land_only' && ce !== 'creature_type') continue;
    out.push({ perm: p.name + (p.label ? ' ' + p.label : ''), kind: 'text',
      candidates: getTextChangeCandidates(p.id).candidates.map(c => c.perm.name + (c.perm.label ? ' ' + c.perm.label : '')).sort() });
  }
  // The exchange-control modal's two lists (getExchangeControlCandidates): "slot" "a", and "b" as
  // narrowed by the current Permanent A, if any. "Exchange control of this creature and target
  // creature …" (Gilded Drake) has only "b", A being the source.
  for (const p of Battlefield.permanents) {
    // (The site's own pick: a modal spell's exchange is the picked mode's — Shifting Grift.)
    const ex = _exchangeControlEffect(p.id);
    if (!ex || (ex.params.exchangeMode !== 'two_targets' && ex.params.exchangeMode !== 'self_and_target')) continue;
    const label = p.name + (p.label ? ' ' + p.label : '');
    const names = (list) => list.map(c => c.perm.name + (c.perm.label ? ' ' + c.perm.label : '')).sort();
    if (ex.params.exchangeMode === 'self_and_target') {
      out.push({ perm: label, kind: 'exchange', slot: 'b', candidates: names(getExchangeControlCandidates(p.id, 'b')) });
      continue;
    }
    out.push({ perm: label, kind: 'exchange', slot: 'a', candidates: names(getExchangeControlCandidates(p.id, 'a')) });
    out.push({ perm: label, kind: 'exchange', slot: 'b', candidates: names(getExchangeControlCandidates(p.id, 'b', ex.params.exchangeTargetA || null)) });
  }
  return out;
}

function summarizeBoard() {
  const finalStates = Battlefield.getAllFinalStates();
  const realPerms = Battlefield.permanents.filter(p => !p.isManualEffect)
    .slice().sort((a, b) => (_cameAt(a) || 0) - (_cameAt(b) || 0));
  const nameOf = (id) => {
    const p = Battlefield.getPermById(id);
    return p ? p.name + (p.label ? ' ' + p.label : '') : id;
  };

  const permanents = [];
  let order = null;
  for (const p of realPerms) {
    const st = finalStates.get(p.id);
    const entry = { perm: nameOf(p.id), final: st ? _summarizeState(st) : null, changedBy: {} };
    const ev = evaluatePermanent(p, Battlefield.permanents, Battlefield.effects, p.id);
    const thisOrder = {};
    for (const L of (ev && ev.layers) || []) {
      const log = L.applicationLog || [];
      if (!log.length) continue;
      thisOrder[L.id] = log.map(a => a.source);
      // Which sources actually changed THIS permanent in this layer, in application order.
      const changed = log.filter(a => a.changes && a.changes.length).map(a => a.source);
      if (changed.length) entry.changedBy[L.id] = changed;
    }
    // Application order per layer is global (same for every inspected permanent).
    if (!order) order = thisOrder;
    permanents.push(entry);
  }

  const effects = Battlefield.effects.map(e => {
    const o = {
      source: e.sourceName || nameOf(e.sourceId),
      layer: e.layer,
      type: e.type,
      scope: e.scope,
    };
    if (e.selfTarget) o.selfTarget = true;
    if (e.disabled) o.disabled = true;
    if (e.targetId) o.target = nameOf(e.targetId);
    if (e.targetIds && e.targetIds.length) o.targets = e.targetIds.map(t => t ? nameOf(t) : null);
    if (e.condition) o.condition = _plain(e.condition);
    o.params = _plain(e.params || {});
    return o;
  });

  return { permanents, order: order || {}, effects };
}

/* ─── Recipe builder ───
   A recipe builds a board from card names instead of a downloaded board:
     { "add": "Card Name", "as": "alias", "controller": "p2", "spell": true, "x": 3, "opts": {...} }
     { "call": ["anyBattlefieldMethod", arg, ...], "as": "alias" }
     { "copy": ["@copier", "@target"] }, { "copyFromZone": ["@copier", "Card Name"] }   (a copy picker's pick)
     { "fire": "@alias", "trigger": 1, "as": "alias", "vote": ["blue", "red"], "color": "red" }   (or "activated": 0)
   "fire" fires the ability at that index of the permanent's current ability list, taking the
   effect text from extractTriggeredAbilities / extractActivatedAbilities as the site's ability
   popup does — use it when the fix is in how an ability line is split into condition and effect.
   "vote" lists the option(s) that got the most votes, as picked in the site's vote pop-up.
   "mode" is the 0-based mode picked in the site's pop-up for a "choose one —" trigger; "modes": [0, 2] the ones ticked for a trigger that may have several.
   A Saga's chapter with modes ("I, II — Choose one —") is a trigger once its first lore counter is on it.
   "color" is the colour picked in the site's pop-up for "protection from the color of your choice", "colors" the list ticked for "that spell's colors".
   "asEach" names every ability one fire makes, in order: a "for each opponent" ability fires once
   an opponent (Nihiloor), and "as" names only the first.
   A trigger whose "if [condition]," the site reads as false at fire time (triggerIf,
   as fireTriggeredAbility does) fires nothing, and "as" names nothing.
   "as" on a call names what the method returns (the pseudo-permanent of a fired ability).
   In call args, "@alias" becomes that permanent's id, "p2" the second player's id, and
   "card:Card Name" the Scryfall card object. Players beyond the first need
   { "call": ["addPlayer", "Name"] } before they are referenced. */
function buildFromRecipe(recipe, cards) {
  Battlefield.clear();
  Battlefield.exile = [];
  Battlefield.nextExileId = 1;
  Battlefield.bestowTargets = new Map();
  const alias = {};
  const card = (name) => {
    if (!cards[name]) throw new Error('No card data for "' + name + '"');
    return JSON.parse(JSON.stringify(cards[name]));
  };
  const player = (ref) => {
    const pl = Battlefield.players[Number(ref.slice(1)) - 1];
    if (!pl) throw new Error('No such player: ' + ref);
    return pl.id;
  };
  const arg = (a) => {
    if (typeof a !== 'string') return a;
    if (a[0] === '@') {
      if (!alias[a.slice(1)]) throw new Error('Unknown alias: ' + a);
      return alias[a.slice(1)];
    }
    if (/^p\d+$/.test(a)) return player(a);
    if (a.startsWith('card:')) return card(a.slice(5));
    return a;
  };
  for (const step of recipe.steps || []) {
    if (step.add) {
      const who = player(step.controller || 'p1');
      Battlefield.activePlayerId = who;
      const opts = Object.assign({ suppressPrompt: true, controller: who, owner: who }, step.opts || {});
      if (step.x != null) opts.xValue = step.x;
      const perm = step.spell ? Battlefield.addSpell(card(step.add), opts) : Battlefield.addPermanent(card(step.add), opts);
      if (!perm || !perm.id) throw new Error('Adding "' + step.add + '" did not return a permanent');
      alias[step.as || step.add] = perm.id;
    } else if (step.copy) {
      // { "copy": ["@copier", "@target"] } — have a copy-card copy a permanent on the
      // battlefield, with the live link the site's copy picker sets (copy-of-a-copy follows it).
      const [copier, target] = step.copy.map(arg);
      const eff = Battlefield.effects.find(e => e.sourceId === copier && e.type === EFFECT_TYPE.COPY);
      const tp = Battlefield.getPermById(target);
      if (!eff || !tp) throw new Error('copy step: no COPY effect or no target');
      eff.params._copyTargetPermId = target;
      // (As the site's copy picker does: a copy as what it is a copy of now, a multi-face card as the face it shows.)
      Battlefield.setCopySource(copier, JSON.parse(JSON.stringify(Battlefield.copiableCardOf(target))));
      Battlefield.syncCopies();
    } else if (step.copyFromZone) {
      // { "copyFromZone": ["@copier", "Card Name"] } — pick that card in the copy picker's zone list
      // (a graveyard or exile, _gatherCopyZoneCards), as setCopyTargetFromZone does.
      const [copier, name] = [arg(step.copyFromZone[0]), step.copyFromZone[1]];
      const eff = Battlefield.effects.find(e => e.sourceId === copier && e.type === EFFECT_TYPE.COPY);
      const picked = eff && eff.params.copyTargetZone && _gatherCopyZoneCards(eff, copier).find(zc => zc.name === name);
      if (!picked) throw new Error('copyFromZone step: no zone copy or no card "' + name + '" in its list');
      eff.params._copyTargetZoneRef = picked.value;
      Battlefield.setCopySource(copier, JSON.parse(JSON.stringify(picked.card)));
    } else if (step.fire) {
      const id = arg(step.fire);
      const states = Battlefield.getAllFinalStates();
      const abilities = ((states.get(id) || {}).abilities || []).slice();
      const isTrigger = step.trigger != null;
      const index = isTrigger ? step.trigger : step.activated;
      const ab = (isTrigger ? Battlefield.triggersOf(id, abilities) : Battlefield.extractActivatedAbilities(abilities))
        .find(a => a.index === index);
      if (!ab) throw new Error('fire step: no ' + (isTrigger ? 'triggered' : 'activated') + ' ability at index ' + index + ' of ' + JSON.stringify(abilities));
      if (isTrigger && (triggerIf(id, ab.fullText, states) || {}).holds === false) continue;
      // "vote": the option(s) picked in the site's vote pop-up as having the most votes.
      let effectText = step.vote ? resolveVoteText(ab.effectText, step.vote) : ab.effectText;
      // "mode": which "• …" mode of a "choose one —" trigger was picked in the site's pop-up (0-based).
      if (step.mode != null) {
        if (!ab.options || !ab.options[step.mode]) throw new Error('fire step: no mode ' + step.mode + ' in ' + JSON.stringify(ab.options));
        effectText = ab.options[step.mode];
      }
      // "modes": those ticked in the pop-up of a trigger that may have several ("choose two —"), 0-based; [] is none yet.
      if (step.modes) {
        if (!ab.severalText) throw new Error('fire step: not a trigger of several modes: ' + ab.fullText);
        effectText = ab.severalText;
      } else if (ab.severalText) throw new Error('fire step: the site asks for the modes of this one at once: say "modes"');
      // "color": the colour picked in the site's pop-up for "protection from the color of your choice".
      // (Not said in the step: an error, or the site would show a pop-up that the recipe skips.)
      const withColor = _colorQuestion(effectText);
      if (step.color) effectText = withColor ? withColor(step.color) : effectText.replace(/the\s+color\s+of\s+your\s+choice/i, step.color);
      else if (withColor) throw new Error('fire step: the site asks for a color: say "color"');
      // "colors": those ticked in the pop-up for "protection from each of that spell's colors".
      if (step.colors) effectText = _writeSpellColors(effectText, step.colors);
      else if (_SPELL_COLORS_RE.test(effectText)) throw new Error('fire step: the site asks for the colors of the spell: say "colors"');
      const before = new Set(Battlefield.permanents.map(p => p.id));
      // fireActivatedAbility: Crew and Saddle go to applyCrew / applySaddle; fireTriggeredAbility: Renown.
      const ret = ab.isRenown ? Battlefield.becomeRenowned(id) && null
        : isTrigger ? Battlefield.addTriggeredAbility(id, ab.index, effectText, ab.fullText, states)
        : ab.isCrew ? Battlefield.applyCrew(id, ab.index, ab.fullText)
        : ab.isSaddle ? Battlefield.applySaddle(id, ab.index, ab.fullText)
        : Battlefield.addActivatedAbility(id, ab.index, effectText, ab.fullText, states, undefined, step.by && arg(step.by));
      // (fireTriggeredAbility: Exchange of Words, Gilded Drake.)
      if (isTrigger && ret) Battlefield.injectTriggeredExchange(ret, id, effectText);
      if (isTrigger && ret) Battlefield.injectTriggeredBecomesLand(ret, id, effectText);   // (Princess Yue; a card that returns itself.)
      if (step.modes && step.modes.length) Battlefield.setModalModeSelections(ret.id, new Set(step.modes));
      if (step.as && ret && ret.id) alias[step.as] = ret.id;
      if (step.asEach) {
        const made = Battlefield.permanents.filter(p => !before.has(p.id) && p.isManualEffect).map(p => p.id);
        step.asEach.forEach((name, i) => { if (made[i]) alias[name] = made[i]; });
      }
    } else if (step.call) {
      const [method, ...rest] = step.call;
      if (typeof Battlefield[method] !== 'function') throw new Error('No Battlefield method: ' + method);
      const ret = Battlefield[method](...rest.map(arg));
      if (step.as && ret && ret.id) alias[step.as] = ret.id;
    } else {
      throw new Error('Unrecognised recipe step: ' + JSON.stringify(step));
    }
  }
  Battlefield.activePlayerId = Battlefield.players[0].id;
  return Battlefield.serialize();
}

/* The pictures of the board are saved as what differs from the one before (packPictures, cards-share.js): put together again, they are what they
   were. Null, or what is wrong. (A live recipe is asked too: a restored board has been through unpackPictures already.) */
function savedPicturesDiffer() {
  const sorted = (o) => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(x => [x, v[x]])) : v));
  const saved = JSON.parse(JSON.stringify(Battlefield.serialize())), pack = packPictures;
  let whole;
  packPictures = (data) => data;
  try { whole = JSON.parse(JSON.stringify(Battlefield.serialize())); } finally { packPictures = pack; }
  if (sorted(unpackPictures(saved)) !== sorted(whole)) return 'saved: a picture of the board is not what it was';
  if (saved.firedAbilities.length > 50 && JSON.stringify(saved).length * 3 > JSON.stringify(whole).length) return 'saved: the pictures of the board are written whole';
  return null;
}

/* The board must come back the same from a file saved a second time and from a share link (cards-share.js), the link's cards being
   fetched by name. Null, or which of the two changed it and where. */
function sharedBoardDiffers() {
  const all = () => JSON.stringify([summarizeBoard(), triggerConditions(), zoneCardStates(), cdaAbilityLists(), targetCandidateLists(), changeLogs(),
    playerCounterStops(), unpaidCosts(), attachNotes(), endedDurations(), choiceRows()], (k, v) => (CARD_PRINT_KEYS.has(k) ? undefined : v));
  const was = all(), saved = JSON.parse(JSON.stringify(Battlefield.serialize()));
  const differs = (how, board) => {
    if (!Battlefield.restore(board)) return how + ': the board was refused';
    const now = all();
    if (now === was) return null;
    let k = 0;
    while (now[k] === was[k]) k++;
    return `${how}: was …${was.slice(Math.max(0, k - 60), k + 60)}… now …${now.slice(Math.max(0, k - 60), k + 60)}…`;
  };
  const twice = differs('saved and opened again', JSON.parse(JSON.stringify(saved)));
  if (twice) return twice;
  const lite = JSON.parse(JSON.stringify(boardForLink(saved))), cards = new Map();
  for (const c of _boardCardsById(saved).values()) {
    const { stickers, ...card } = c;
    if (!cards.has(_isTokenCard(c) + c.name)) cards.set(_isTokenCard(c) + c.name, card);
  }
  if (JSON.stringify(lite).includes('"prints_search_uri"')) return 'link: it holds a whole card';
  let back = null;
  boardFromLink(lite, (name, token) => Promise.resolve(cards.get(!!token + name))).then(b => { back = b; }, e => { back = e; });
  if (typeof drainMicrotasks === 'function') drainMicrotasks(); else return null;   // (Node: only under jsc.)
  if (!back || back instanceof Error) return 'link: it could not be read (' + back + ')';
  return differs('link', back);
}

/* What the Analyze pop-up says of the cards an assert names, line by line: [{ perm, lines: [[kind, "6: Gains trample", …]] }] (an emblem's as "Emblem 6: …"). */
function analyzedCards(asserts) {
  const was = JSON.stringify(Battlefield.serialize());
  const said = (asserts || []).filter(a => a.analyzed).map(a => {
    const p = Battlefield.permanents.find(x => x.name === a.analyzed);
    const says = (e) => e.layer + ': ' + _aaDescribeEffect(e);
    return { perm: a.analyzed, lines: p ? analyzeAbilities(p).map(l => [l.kind, ...l.effects.map(says), ...l.emblem.map(e => 'Emblem ' + says(e))]) : [] };
  });
  if (said.length && JSON.stringify(Battlefield.serialize()) !== was) throw new Error('Analyze changed the board');
  return said;
}

/* Everything the runner compares or asserts of the board as it stands. */
function record(out, asserts) {
  out.analyzed = analyzedCards(asserts);
  out.against = againstRules(asserts);
  if ((asserts || []).some(a => a.manaValue)) out.manaValues = Battlefield.permanents.map(p => [p.name + (p.label ? ' ' + p.label : ''), (Battlefield.getAllFinalStates().get(p.id) || {}).manaValue]);
  if ((asserts || []).some(a => a.textBox)) out.textBoxes = Battlefield.permanents.map(p => ({ perm: p.name + (p.label ? ' ' + p.label : ''), fs: Battlefield.getAllFinalStates().get(p.id), p })).filter(x => x.fs)
    .map(x => ({ perm: x.perm, are: textBoxParagraphs(_abilityLinesOnCard(x.p, x.fs), x.fs.allPrintedAbilities, x.fs).map(para => para.map(w => w.text).join(' | ')) }));
  out.actual = summarizeBoard();
  out.triggerConditions = triggerConditions();
  out.zoneCards = zoneCardStates();
  out.cdaAbilities = cdaAbilityLists();
  out.targetCandidates = targetCandidateLists();
  out.changeLogs = changeLogs();
  out.playerCounterStops = playerCounterStops();
  out.unpaidCosts = unpaidCosts();
  out.attachNotes = attachNotes();
  out.stateBased = stateBased();
  out.rows = Battlefield.permanents.map(p => p.name);
  out.endedDurations = endedDurations();
  out.choiceRows = choiceRows();
}

/* ─── Main ─── */
(function main() {
  const scripts = JSON.parse(readFile(_args[0]));
  for (const f of scripts) load(f);
  // The site fills TypeCatalog from Scryfall at startup (TypeCatalog.init in ui-core.js) and
  // the parser relies on it. Load the saved copy so headless parsing matches the browser.
  const catalog = JSON.parse(readFile('tests/type-catalog.json'));
  for (const k of Object.keys(catalog)) {
    TypeCatalog[k] = new Set([...(TypeCatalog[k] || []), ...catalog[k]]);
  }
  TypeCatalog.loaded = true;
  // The page's X-value prompt has no headless equivalent; fail loudly if anything reaches it.
  globalThis.prompt = () => { throw new Error('prompt() called headlessly'); };
  let rest = _args.slice(1);
  const building = rest[0] === '--build';
  if (building) rest = rest.slice(1);
  for (const path of rest) {
    const out = { path };
    try {
      const fx = JSON.parse(readFile(path));
      let board = fx.board || fx;
      if (building) {
        // Round-trip through restore so the recorded result is what a later check will see.
        board = out.board = JSON.parse(JSON.stringify(buildFromRecipe(fx.recipe, fx.cards)));
      }
      if (!Battlefield.restore(board)) throw new Error('Battlefield.restore() rejected the board');
      record(out, building ? fx.recipe.asserts : fx.asserts);
      out.shared = savedPicturesDiffer() || sharedBoardDiffers();
      // A recipe marked "live" is also played again step by step and judged as it then stands, never saved: what a live action leaves
      // behind is hidden by a restore, which reads every card afresh (a choice lost as the card is turned face down and up).
      const live = building ? fx.recipe.live && fx.cards : fx.live;
      if (live) { buildFromRecipe(fx.recipe, live); out.shared = out.shared || savedPicturesDiffer(); out.live = {}; record(out.live, building ? fx.recipe.asserts : fx.asserts); }
    } catch (e) {
      out.error = String(e) + (e && e.stack ? '\n' + String(e.stack).split('\n').slice(0, 6).join('\n') : '');
    }
    print('@@RESULT ' + JSON.stringify(out));
  }
})();
