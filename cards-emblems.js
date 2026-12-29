/* cards-emblems.js: the emblems a spell or an ability gives (CR 114).

   "You get an emblem with "Creatures you control get +2/+2 and have flying."" gives that player an emblem, an object of its own in the command zone:
   it has the ability, has its own timestamp, and stays when the planeswalker has left (CR 114.4, 611.3). (Until 2026-12-26 the words in quotes were read
   as the fired ability's own effect, or as nothing.) The parser takes the sentence out and leaves a marker (_emblemMarker) that says who gets it;
   syncEmblems() makes the emblems the markers on the board call for and takes them away with the spell or fired ability, as syncRing() does.
   An emblem says which one made it: `by`, on its entry in player.emblems and in a saved board. */

const _EMBLEM_WHO = 'you|target player|target opponent|each opponent|each player dealt damage this way';
const _EMBLEM_GIVEN_RE = new RegExp(`\\b(${_EMBLEM_WHO}) (gets?) an emblem with,? ((?:"[^"]*"(?:,? and "[^"]*")*)|'[^"]*')\\.?`, 'gi');

/* The text with each such emblem's abilities taken out ("You get emblem number 1."), and those abilities, a line each, as the emblem has them: an
   ability it gives in turn is in single quotes inside the card's ("Mountains you control have '{T}: …'"). */
function _takeOutEmblems(text) {
  const abilities = [];
  text = String(text || '').replace(/[“”]/g, '"').replace(_EMBLEM_GIVEN_RE, (_, who, gets, quoted) => {
    const lines = quoted[0] === '"' ? quoted.match(/"[^"]*"/g).map(q => q.slice(1, -1).replace(/(^|\s)'(?=[A-Z{])(.*)'(?=$|[\s.,])/, '$1"$2"'))
      : [quoted.slice(1, -1)];
    abilities.push(lines.map(l => l.charAt(0).toUpperCase() + l.slice(1) + (/[.!"]$/.test(l) ? '' : '.')).join('\n'));
    return `${who} ${gets} emblem number ${abilities.length}.`;
  });
  return { text, abilities };
}
/* What a rewrite of the text left of it, with the emblems' abilities as they were. */
function _putBackEmblems(text, original) {
  const said = [...String(original || '').replace(/[“”]/g, '"').matchAll(_EMBLEM_GIVEN_RE)].map(m => m[0].replace(new RegExp(`^(?:${_EMBLEM_WHO}) gets? `, 'i'), ''));
  return String(text || '').replace(/\bemblem number (\d+)\.?/gi, (m, n) => said[n - 1] || m);
}

Object.assign(Battlefield, {
  /* Whose command zone it is shown in, and who controls it: a plane's or phenomenon's planar controller is the player whose turn it is (CR 311.5,
     312.4), any other such card stays its owner's. */
  commandPlayerOf(perm) {
    return (/^(?:Plane|Phenomenon)$/.test(perm.commandKind) && this.turnPlayerId()) || perm.owner || 'player_0';
  },
  /* The emblems the spells and fired abilities on the board give: [{ by, n, playerId, name, text }]. */
  _emblemsGiven() {
    const out = [];
    let states = null;
    for (const e of this.effects) {
      if (!e._emblemMarker || e.disabled) continue;
      const row = this.getPermById(e.sourceId);
      if (!row || row._emblemRemoved) continue;
      if (e.asLongAsCondition) {
        states = states || this.getAllFinalStates();
        if (!e.asLongAsCondition(states.get(row.id) || {}, states)) continue;
      }
      const you = row.controller || row.owner || 'player_0', { who, n, text } = e._emblemMarker;
      const whom = who === 'you' ? [you] : who === 'target player' ? [row._targetPlayerId] : who === 'target opponent' ? [row._targetOpponentPlayerId]
        : this.players.map(pl => pl.id).filter(id => id !== you);
      const src = this.getPermById(row.abilitySourceId) || row._leftSource || row;
      const name = src.name || row.name.replace(/ \((?:trigger|activated|chapter \w+)\)$/, '');
      for (const playerId of whom) if (playerId) out.push({ by: row.id, n, playerId, text: text.replace(/\bthis card\b/g, name), name: `${name} Emblem` });
    }
    return out;
  },

  /* Never inside an evaluation. */
  syncEmblems() {
    if (this._restoringBoard) return;
    if (!this.effects.some(e => e._emblemMarker) && !this.players.some(pl => (pl.emblems || []).some(em => em.by))) return;
    const given = this._emblemsGiven(), open = this.activePlayerId;
    const isIt = (em, g, pl) => em.by === g.by && (em.n || 1) === g.n && pl.id === g.playerId;
    try {
      for (const pl of this.players) {
        this.activePlayerId = pl.id;   // (addEmblem and removeEmblem work on the open player's emblems)
        for (let i = (pl.emblems || []).length - 1; i >= 0; i--) {
          const em = pl.emblems[i];
          if (em.by && !given.some(g => isIt(em, g, pl))) this.removeEmblem(i, { withRow: true });
        }
        for (const g of given) {
          if (g.playerId !== pl.id || (pl.emblems || []).some(em => isIt(em, g, pl))) continue;
          const row = this.getPermById(g.by), later = this.permanents.some(p => p.timestamp > row.timestamp);
          const em = this.addEmblem({ name: g.name, layout: 'emblem', type_line: 'Emblem', oracle_text: g.text, colors: [] });
          Object.assign(pl.emblems[pl.emblems.length - 1], { by: g.by, n: g.n });
          // (Its player picked, or its mode, after other things came: it is still of the time of the ability that gave it.)
          if (later) {
            em.timestamp = row.timestamp + g.n / 10;
            for (const e of this.effects) if (e.sourceId === em.id) e.timestamp = em.timestamp;
          }
        }
      }
    } finally { this.activePlayerId = open; }
  },
});

/* [KEY: DUNGEON] Dungeons (CR 309): a dungeon is in the command zone and never a permanent (309.2), so it is kept as an emblem is, without an effect of
   its own. A room ("Arena — Goad target creature.") is an ability that triggers as its owner moves their venture marker into it (309.4c): fired from
   the dungeon's menu. Where the marker is, and which room leads where, is not kept (Conor, 2026-12-26). */
/* The other cards that stay in the command zone and are no permanents (311.2 to 315.2): a plane, phenomenon, vanguard, scheme or conspiracy. Such a card is
   added as a permanent is, for its choices, counters and effects, and is then left out wherever an emblem is (`isEmblem`; `commandKind` says which
   it is). */
function _commandCardKind(card) {
  const m = String((card && card.type_line) || '').match(/\b(Plane|Phenomenon|Vanguard|Scheme|Conspiracy)\b/);
  return m ? m[1] : '';
}
const _emblemWord = (p) => p.isDungeon ? 'Dungeon' : p.commandKind || 'Emblem';
function _dungeonFace(card) {
  return [...((card && card.card_faces) || []), card].find(f => f && /^Dungeon\b/.test(f.type_line || '')) || null;
}
/* Its lines as the triggers they are, by their place among them; a line that is no room ("You can't enter this dungeon unless …") as ''. */
function _roomTriggers(lines) {
  return (lines || []).map(line => {
    const room = String(line).match(/^\s*[^\n\u2014"]+?\s*\u2014\s*(\S.*)$/);
    return room ? 'When you move your venture marker into this room, ' + room[1].charAt(0).toLowerCase() + room[1].slice(1) : '';
  });
}
