/* cards-ring.js: the Ring (CR 701.54).

   "The Ring tempts you" gives a player the emblem The Ring, one more of its four abilities each time, and has them choose a creature they control as
   their Ring-bearer, which it is until they choose another or another player gains control of it. Kept as:
   - how often each player was tempted: what the player typed or a Saga's chapters did (gameState.ringTempts), and once more for each spell and
     fired ability on the board that tempts (its _ringMarker, cards-parser.js), so removing one, or answering No to its question, takes it back;
   - the Ring-bearer: perm.ringBearerOf, the player's id. It is no copiable value (701.54b).
   syncRing() keeps the emblem and the Ring-bearers in step after every action (cards-durations.js) and as the board is drawn; never call it inside
   an evaluation. */

const RING_ABILITIES = [
  "Your Ring-bearer is legendary and can't be blocked by creatures with greater power.",
  'Whenever your Ring-bearer attacks, draw a card, then discard a card.',
  "Whenever your Ring-bearer becomes blocked by a creature, that creature's controller sacrifices it at end of combat.",
  'Whenever your Ring-bearer deals combat damage to a player, each opponent loses 3 life.',
];
const RING_PICTURE = 'https://cards.scryfall.io/normal/front/7/2/7215460e-8c06-47d0-94e5-d1832d0218af.jpg';
const _isRingEmblem = (card) => !!card && /^The Ring(?: \/\/ |$)/.test(card.name || '') && /\bEmblem\b/.test(card.type_line || '');

/* Is this state its controller's Ring-bearer? */
const _isRingBearer = (st) => !!(st && st.ringBearerOf && st.ringBearerOf === st.controller);

Object.assign(Battlefield, {
  /* The spells and fired abilities that tempt a player, in the order they were made: [{ id, playerId, counted }]. */
  _ringTempters() {
    const out = [], count = new Map(this.players.map(pl => [pl.id, (pl.gameState && pl.gameState.ringTempts) || 0]));
    let states = null;
    const markers = this.effects.filter(e => e._ringMarker && !e._ringChapters && !e.disabled);
    const at = (e) => (this.getPermById(e.sourceId) || {}).timestamp || 0;
    for (const e of markers.sort((a, b) => at(a) - at(b))) {
      const perm = this.getPermById(e.sourceId);
      if (!perm) continue;
      const playerId = perm.controller || perm.owner || 'player_0';
      // ("… if the Ring has tempted you four or more times this game. Otherwise, the Ring tempts you": Frodo, Sauron's Bane.)
      if (e._ringUnless && count.get(playerId) >= e._ringUnless) continue;
      if (e.asLongAsCondition) {
        states = states || this.getAllFinalStates();
        if (!e.asLongAsCondition(states.get(perm.id) || {}, states)) continue;
      }
      // (The row of a chapter whose Saga has left or turned over: the player's count has it already.)
      const counted = !!perm._chapterOf;
      if (!counted) count.set(playerId, (count.get(playerId) || 0) + 1);
      out.push({ id: perm.id, playerId, counted });
    }
    return out;
  },

  /* What the last syncRing() counted, for a condition read inside an evaluation: { playerId: times }. */
  _ringCounts: {},

  /* How many times the Ring has tempted a player this game. */
  ringTempted(playerId) {
    const pl = this.getPlayer(playerId);
    return Math.max(0, ((pl && pl.gameState && pl.gameState.ringTempts) || 0) + this._ringTempters().filter(t => t.playerId === playerId && !t.counted).length);
  },

  /* Tempted once more, or once less, by hand (the player pop-up) or by a Saga's chapter. */
  temptWithRing(playerId, by = 1) {
    const pl = this.getPlayer(playerId);
    if (!pl || this.ringTempted(playerId) + by < 0) return;
    pl.gameState.ringTempts = (pl.gameState.ringTempts || 0) + by;
    this._invalidate();
    this.syncRing();
  },

  /* A Saga's chapters that tempt do it once, as the lore counter goes on (`had`: how many there were before); taking it off takes that back. */
  _applyChapterRing(saga, had) {
    if (this._restoringBoard) return;
    const lore = (saga.counters || {}).lore || 0;
    const chapters = this.effects.filter(e => e.sourceId === saga.id && e._ringChapters && !e.disabled).flatMap(e => e._ringChapters).filter(n => !this.chapterMissed(saga.id, n));
    const by = chapters.filter(n => n > had && n <= lore).length - chapters.filter(n => n > lore && n <= had).length;
    if (by) this.temptWithRing(saga.controller || saga.owner || 'player_0', by);
  },

  /* The player's Ring-bearer, or null. */
  ringBearer(playerId) {
    return this.permanents.find(p => p.ringBearerOf === playerId) || null;
  },
  setRingBearer(playerId, permId) {
    this._invalidate();
    for (const p of this.permanents) if (p.ringBearerOf === playerId) delete p.ringBearerOf;
    const perm = permId && this.getPermById(permId);
    if (perm) perm.ringBearerOf = playerId;
    this.syncRing();
  },

  /* A tempted player has the emblem with as many of its abilities as times they were tempted; a Ring-bearer another player controls is none. */
  syncRing() {
    if (this._restoringBoard) return;
    const counts = this._ringCounts;
    this._ringCounts = {};
    const emblemOf = (pl) => (pl.emblems || []).findIndex(em => _isRingEmblem(em.card));
    const bearers = this.permanents.filter(p => p.ringBearerOf);
    if (!bearers.length && !this.effects.some(e => e._ringMarker) && !this.players.some(pl => (pl.gameState && pl.gameState.ringTempts) || emblemOf(pl) >= 0)) return;
    for (const pl of this.players) {
      const times = this.ringTempted(pl.id), open = this.activePlayerId;
      this._ringCounts[pl.id] = times;
      let at = emblemOf(pl);
      this.activePlayerId = pl.id;   // (addEmblem and removeEmblem work on the open player's emblems)
      try {
        if (at >= 0 && (!times || !this.getPermById(pl.emblems[at].permId))) { this.removeEmblem(at); at = -1; }
        if (times && at < 0) {
          this.addEmblem({ name: 'The Ring', layout: 'emblem', type_line: 'Emblem', oracle_text: RING_ABILITIES[0], colors: [], image_uris: { normal: RING_PICTURE } });
          at = emblemOf(pl);
        }
      } finally { this.activePlayerId = open; }
      if (at < 0) continue;
      // The first ability is the only one with an effect; the others are fired from the emblem.
      const em = pl.emblems[at], perm = this.getPermById(em.permId), text = RING_ABILITIES.slice(0, times).join('\n');
      if (!perm || perm.oracleText === text) continue;
      em.card = { ...em.card, oracle_text: text };
      Object.assign(perm, { oracleText: text, printedAbilities: extractAbilities(text), scryfallData: em.card });
      this._invalidate();
    }
    if (JSON.stringify(this._ringCounts) !== JSON.stringify(counts)) this._invalidate();
    const states = bearers.length ? this.getAllFinalStates() : null;
    for (const p of bearers) {
      const st = states.get(p.id);
      if (!this.ringTempted(p.ringBearerOf) || (!p.phasedOut && st && st.controller !== p.ringBearerOf)) { delete p.ringBearerOf; this._invalidate(); }
    }
  },
});

/* Whom a player may choose as their Ring-bearer: a creature they control. */
function getRingCandidates(playerId) {
  const states = Battlefield.getAllFinalStates();
  return Battlefield.permanents.filter(p => {
    const st = states.get(p.id), stack = Battlefield.getStack(p.id);
    if (!_isPermanent(p) || p.phasedOut || !st || st.controller !== playerId || (stack && stack[0] !== p.id)) return false;
    return (st.types || []).includes('Creature') || p.ringBearerOf === playerId;
  });
}
/* The player a spell, a fired ability or a Saga's chapter has tempted, or null: its row lists whom they may choose. */
function ringTemptedBy(permId) {
  const perm = Battlefield.getPermById(permId);
  if (!perm || !Battlefield.effects.some(e => e.sourceId === permId && e._ringMarker)) return null;
  const lore = (perm.counters || {}).lore || 0;
  if (Battlefield.effects.some(e => e.sourceId === permId && e._ringChapters && !e.disabled && e._ringChapters.some(n => n <= lore && !Battlefield.chapterMissed(permId, n)))) return perm.controller || perm.owner;
  return (Battlefield._ringTempters().find(t => t.id === permId) || {}).playerId || null;
}
