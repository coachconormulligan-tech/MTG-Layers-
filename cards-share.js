/* A board as a share link carries it (ui-core.js: shareBoard; DOM-free). A saved board holds each card's whole Scryfall object (about 5 KB);
   a link holds the card's name and fetches the card again when it is opened. Wherever a card is stored (battlefield, graveyards, exile, a
   fired ability's picture of the board, what a Clone copies, …) it becomes { $c: name }, with $t for a token and, beside it, anything the
   stored card has that the board's card of that name has not (its stickers, a copy's "except it's a 1/1"). */

// What a stored card is for besides its rules: pictures, prices, links, printings. The fetched card brings its own.
const CARD_PRINT_KEYS = new Set(['object', 'id', 'oracle_id', 'multiverse_ids', 'mtgo_id', 'mtgo_foil_id', 'arena_id', 'tcgplayer_id', 'tcgplayer_etched_id', 'cardmarket_id', 'resource_id',
  'lang', 'released_at', 'uri', 'scryfall_uri', 'highres_image', 'image_status', 'image_updated_at', 'image_uris', 'legalities', 'games', 'reserved', 'game_changer', 'foil', 'nonfoil', 'finishes',
  'oversized', 'promo', 'promo_types', 'reprint', 'variation', 'variation_of', 'set_id', 'set', 'set_name', 'set_type', 'set_uri', 'set_search_uri', 'scryfall_set_uri', 'rulings_uri',
  'prints_search_uri', 'collector_number', 'digital', 'rarity', 'watermark', 'flavor_text', 'flavor_name', 'card_back_id', 'artist', 'artist_ids', 'illustration_id', 'border_color', 'frame',
  'frame_effects', 'security_stamp', 'full_art', 'textless', 'booster', 'story_spotlight', 'edhrec_rank', 'penny_rank', 'prices', 'related_uris', 'purchase_uris', 'preview', 'attraction_lights',
  'content_warning', 'chosen_print', 'all_parts', 'produced_mana', 'printed_name', 'printed_text', 'printed_type_line']);

/* The card as another printing shows it: its picture, set, frame and artist, nothing of its rules (print: a card from printingsOf). */
const FACE_PRINT_KEYS = ['image_uris', 'artist', 'artist_id', 'illustration_id', 'flavor_text', 'flavor_name', 'watermark'];
function cardInPrinting(card, print) {
  const out = {}, take = (to, from, keys) => { for (const k of keys) if (from[k] !== undefined) to[k] = from[k]; else delete to[k]; return to; };
  for (const k of Object.keys(card)) if (!CARD_PRINT_KEYS.has(k)) out[k] = card[k];
  take(out, print, CARD_PRINT_KEYS);
  const faces = print.card_faces || [];
  if (card.card_faces) out.card_faces = card.card_faces.map((f, i) => (faces[i] ? take({ ...f }, faces[i], FACE_PRINT_KEYS) : f));
  out.chosen_print = true;      // (a share link then names the printing: _cardForLink)
  return out;
}

Object.assign(Battlefield, {
  /* Another printing of a permanent's card. Its abilities fired before show it too, and so does the command zone. */
  setPrinting(permId, print) {
    const perm = this.getPermById(permId);
    if (!perm || !perm.scryfallData) return;
    const was = perm.scryfallData, card = cardInPrinting(was, print);
    for (const p of this.permanents) {
      if (p !== perm && !(p.abilitySourceId === permId && p.scryfallData === was)) continue;
      const face = _resolveCardFace(card, p.activeFaceIndex || 0);
      p.scryfallData = card;
      p.imageUri = face.image_uris?.small || face.image_uris?.normal || null;
      p.illustrator = face.artist || card.artist || '';
      if (p.faceImages) p.faceImages = card.card_faces.map(f => f.image_uris?.small || f.image_uris?.normal || null);
    }
    const own = _ownFace(perm);
    if (own.originalCard) own.originalCard = cardInPrinting(own.originalCard, print);
    for (const pl of this.players) for (const c of pl.commanders || []) if (c.linkedPermId === permId) Object.assign(c, { card: cardInPrinting(c.card, print), imageUri: perm.imageUri.replace('/small/', '/normal/') });
    this._invalidate();
  },
});

const _isStoredCard = (o) => !!o && typeof o === 'object' && !Array.isArray(o) && typeof o.name === 'string' && typeof o.type_line === 'string';

/* Drop keys whose value is a default (null / false / empty array / empty object): Battlefield.restore() reads every such field of a
   permanent, fired ability, player, exiled card or commander through a guard, so a missing key restores the same. (Not guessedTargetSubjects: there an
   empty list says no target was guessed, and a missing one that the board was saved before that was noted.) */
function _stripDefaults(obj) {
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (k === 'guessedTargetSubjects' && v) continue;
    if (v === undefined || v === null || v === false || (Array.isArray(v) && !v.length) || (v && typeof v === 'object' && !Object.keys(v).length)) delete obj[k];
  }
  return obj;
}

/* The pictures of the board that spells, fired abilities and Saga chapters keep are nearly the same from one to the next, and each holds every row
   there was: 366 activations of one ability made a save of 55 MB. So a saved board has the first picture of each kind whole, as a list, and every later
   one as what differs from the one before: { gone: [ids], order: [ids], set: [what is new, or the changed keys of what was there] }, each key only
   where there is any. A board saved before 2026-12-30 has only lists. Neither function changes the board it is given. */
const _pictureId = (x) => (Array.isArray(x) ? x[0] : x.id);
const _pictureBody = (x) => (Array.isArray(x) ? x[1] : x);

/* Are the two the same once written as JSON? */
function _sameSaved(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => _sameSaved(x, b[i]));
  for (const k in a) if (!_sameSaved(a[k], b[k])) return false;
  for (const k in b) if (b[k] !== undefined && a[k] === undefined) return false;
  return true;
}

/* The keys of `now` that differ from `was`, or null. A list that goes on from the old one is { $keep: how many, add: the rest }. */
function _pictureChange(was, now) {
  let out = null;
  for (const k in now) {
    const a = was[k], b = now[k];
    if (b === undefined || _sameSaved(a, b)) continue;
    let keep = 0;
    if (Array.isArray(a) && Array.isArray(b)) while (keep < a.length && keep < b.length && _sameSaved(a[keep], b[keep])) keep++;
    (out = out || {})[k] = keep > 2 ? { $keep: keep, add: b.slice(keep) } : b;
  }
  const gone = Object.keys(was).filter(k => was[k] !== undefined && now[k] === undefined);
  if (gone.length) (out = out || {}).$gone = gone;
  return out;
}

/* Every list of a picture, written anew by fn(kind, list), in the order they are saved. */
function _mapPictures(data, fn) {
  const one = (o) => {
    const out = { ...o };
    if (o.firedAtStates) out.firedAtStates = fn('states', o.firedAtStates);
    if (o.chapters) out.chapters = o.chapters.map(c => (c.states ? { ...c, states: fn('chapter', c.states) } : c));
    const snap = o.firedAtSnapshot;
    if (snap) {
      out.firedAtSnapshot = { ...snap };
      if (snap.states) out.firedAtSnapshot.states = fn('cast', snap.states);
      if (snap.perms) out.firedAtSnapshot.perms = fn('perms', snap.perms);
    }
    return out;
  };
  const out = { ...data };
  for (const k of ['perms', 'firedAbilities']) if (data[k]) out[k] = data[k].map(one);
  return out;
}

function packPictures(data) {
  const last = {};   // (kind -> { list, byId } of the picture before)
  return _mapPictures(data, (kind, list) => {
    const was = last[kind], byId = new Map(list.map(x => [_pictureId(x), x]));
    if (byId.size !== list.length) return delete last[kind], list;   // (two of one id: never seen, left whole, and unpackPictures starts anew with it)
    last[kind] = { list, byId };
    if (!was) return list;
    const out = {}, set = [], fresh = [];
    for (const [id, x] of byId) {
      const old = was.byId.get(id);
      if (!old) { fresh.push(id); set.push(x); continue; }
      const change = _pictureChange(_pictureBody(old), _pictureBody(x));
      if (change) set.push(Array.isArray(x) ? [id, change] : { id, ...change });
    }
    const gone = [], stay = [];
    for (const id of was.byId.keys()) (byId.has(id) ? stay : gone).push(id);
    const ids = [...byId.keys()];
    if (gone.length) out.gone = gone;
    if (![...stay, ...fresh].every((id, i) => id === ids[i])) out.order = ids;
    if (set.length) out.set = set;
    return out;
  });
}

function unpackPictures(data) {
  const last = {};
  return _mapPictures(data, (kind, saved) => {
    if (Array.isArray(saved)) { last[kind] = new Map(saved.map(x => [_pictureId(x), x])); return saved; }
    const byId = new Map(last[kind]);
    for (const id of saved.gone || []) byId.delete(id);
    for (const x of saved.set || []) {
      const id = _pictureId(x), old = byId.get(id);
      if (!old) { byId.set(id, x); continue; }
      const { $gone, ...change } = _pictureBody(x), was = _pictureBody(old), now = { ...was };
      for (const k of Object.keys(change)) { const v = change[k]; now[k] = v && v.$keep ? [...was[k].slice(0, v.$keep), ...v.add] : v; }
      for (const k of $gone || []) delete now[k];
      byId.set(id, Array.isArray(x) ? [id, now] : now);
    }
    last[kind] = saved.order ? new Map(saved.order.map(id => [id, byId.get(id)])) : byId;
    return [...last[kind].values()];
  });
}

/* The board's own cards by Scryfall id: what a link's name brings back. */
function _boardCardsById(data) {
  data = unpackPictures(data);
  const byId = new Map(), note = (card) => { if (_isStoredCard(card) && card.id && !byId.has(card.id)) byId.set(card.id, card); };
  for (const p of data.perms || []) note(p.scryfallData);
  for (const e of data.exile || []) note(e.card);
  for (const pl of data.players || []) {
    for (const o of [...(pl.commanders || []), ...(pl.emblems || [])]) note(o.card);
    for (const c of pl.graveyard || []) note(c);
    note(pl.libraryTop);
  }
  for (const o of [...(data.perms || []), ...(data.firedAbilities || [])]) {
    for (const c of o.linkedCards || []) note(c);
    if (o.leftSource) note(o.leftSource.card);
    for (const p of (o.firedAtSnapshot && o.firedAtSnapshot.perms) || []) if (p.card) note(p.card);
  }
  return byId;
}

function _cardForLink(card, byId) {
  const base = card.id && byId.get(card.id), out = {};
  if (base) { out.$c = base.name; if (_isTokenCard(base)) out.$t = 1; if (base.chosen_print) out.$p = base.id; }
  // (A card no longer on the board, which a Clone still copies: all of it, and the pictures of the card of its name. One made for a copy has no pictures.)
  else if (card.id) { out.$c = card.name; out.$own = 1; }
  for (const k of new Set([...Object.keys(card), ...Object.keys(base || {})])) {
    if (CARD_PRINT_KEYS.has(k)) continue;
    // (Stickers are the card's own, never Scryfall's.)
    if (k === 'stickers' ? !(card.stickers || []).length : base && JSON.stringify(card[k]) === JSON.stringify(base[k])) continue;
    if (card[k] !== undefined) out[k] = card[k]; else (out.$x = out.$x || []).push(k);
  }
  return out;
}

const PICTURE_STATE_KEYS = ['counters', 'name', 'types', 'supertypes', 'subtypes', 'power', 'toughness', 'colors', 'abilities', 'oracleText', 'manaValue', 'manaCost', 'timesAttackedThisTurn',
  'owner', 'controller', 'isToken', 'isFaceDown', 'tapped', 'traits', 'permId', 'attackingPlayerId', 'blockingId', 'pairedWith', 'ringBearerOf', 'turnMarks', 'isCommander'];

/* Each spell and fired ability keeps a picture of the board as it was (firedAtSnapshot, firedAtStates). In a link each permanent in it is written as
   what differs from the permanent of the board as its card prints it: `fill` false takes that away, true puts it back. Changes the board given. */
function _picturesForLink(data, fill) {
  const printed = new Map();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const basesOf = (id) => {
    if (printed.has(id)) return printed.get(id);
    const r = (data.perms || []).find(p => p.id === id);
    let bases = [{}, {}, {}];
    if (r && r.scryfallData) {
      const p = createPermanent(r.scryfallData, r.timestamp, { faceIndex: r.faceIndex || 0, isToken: !!r.isToken, suppressPrompt: true });
      const own = { id, owner: r.owner || 'player_0', controller: r.controller || r.owner || 'player_0' };
      const st = createBaseState(Object.assign(p, own));
      const pic = JSON.parse(JSON.stringify({ ...own, name: p.name, imageUri: p.imageUri, isToken: !!p.isToken, isManualEffect: !!p.isManualEffect, label: null, traits: [], counters: {},
        printedTypes: p.printedTypes, printedSupertypes: p.printedSupertypes, printedSubtypes: p.printedSubtypes, printedPower: p.printedPower, printedToughness: p.printedToughness,
        isTransformable: p.isTransformable, isChooseableFace: p.isChooseableFace, timestamp: r.timestamp }));
      const state = JSON.parse(JSON.stringify({ ...st, permId: id, traits: [], counters: {} }));
      // (The states a trigger or ability keeps are the shorter ones: only what a condition or a target restriction asks for.)
      const short = {};
      for (const k of PICTURE_STATE_KEYS) short[k] = state[k] === undefined ? (k === 'isToken' ? !!p.isToken : k === 'timesAttackedThisTurn' ? 0 : ['isFaceDown', 'tapped', 'isCommander'].includes(k) ? false : null) : state[k];
      bases = [pic, state, short];
    }
    printed.set(id, bases);
    return bases;
  };
  const one = (o, base, full) => {
    const out = {};
    if (fill) {
      const { $x, $full, ...own } = o;
      Object.assign(out, JSON.parse(JSON.stringify(base)), own);
      for (const k of $x || []) delete out[k];
      return out;
    }
    for (const k of Object.keys(o)) if (o[k] !== undefined && !same(o[k], base[k])) out[k] = o[k];
    const gone = Object.keys(base).filter(k => o[k] === undefined);
    if (gone.length) out.$x = gone;
    if (full) out.$full = 1;
    return out;
  };
  const states = (entries) => entries.map(([id, st]) => [id, one(st, basesOf(id)[(fill ? st.$full : 'allPrintedAbilities' in st) ? 1 : 2], 'allPrintedAbilities' in st)]);
  for (const o of [...(data.perms || []), ...(data.firedAbilities || [])]) {
    if (o.firedAtStates) o.firedAtStates = states(o.firedAtStates);
    for (const c of o.chapters || []) c.states = states(c.states);
    const snap = o.firedAtSnapshot;
    if (!snap) continue;
    if (snap.states) snap.states = states(snap.states);
    if (snap.perms) snap.perms = snap.perms.map(p => ({ ...one(p, basesOf(p.id)[0]), id: p.id }));
  }
}

/* The board to put in a link. The board given is left as it is. */
function boardForLink(data) {
  data = unpackPictures(data);
  const byId = _boardCardsById(data);
  data = JSON.parse(JSON.stringify(data));
  _picturesForLink(data, false);
  const walk = (o) => {
    if (_isStoredCard(o)) return _cardForLink(o, byId);
    if (Array.isArray(o)) return o.map(walk);
    if (!o || typeof o !== 'object') return o;
    const out = {};
    for (const k of Object.keys(o)) if (o[k] !== undefined) out[k] = walk(o[k]);
    return out;
  };
  const lite = walk(data);
  lite.pics = 1;   // (Its pictures are written short. A link made before 2026-12-24 holds them whole.)
  for (const o of [...(lite.perms || []), ...(lite.firedAbilities || []), ...(lite.exile || [])]) _stripDefaults(o);
  for (const f of lite.firedAbilities || []) if (f.leftSource) _stripDefaults(f.leftSource);
  for (const pl of lite.players || []) {
    // (restore fills in what is missing from DEFAULT_GAME_STATE.)
    const gs = pl.gameState || {};
    for (const k of Object.keys(gs)) if (gs[k] === DEFAULT_GAME_STATE[k] || (gs[k] && typeof gs[k] === 'object' && !Object.keys(gs[k]).length)) delete gs[k];
    for (const o of [...(pl.commanders || []), ...(pl.emblems || [])]) _stripDefaults(o);
    _stripDefaults(pl);
  }
  return packPictures(lite);   // (Last: a picture like the one before is an empty object, which _stripDefaults would drop.)
}

/* The board a link held, its cards fetched again: getCard(name, isToken, print) gives a promise of the card (print: the id of the printing chosen, if one was). A card that can't be fetched is left
   out. Links made before 2026-12-24 name some cards in keys of their own (cardName, libraryTopName, linkedCardNames). */
async function boardFromLink(lite, getCard) {
  lite = unpackPictures(lite);
  const found = new Map(), key = (name, token, print) => (token ? 'T:' : 'C:') + name + (print ? '|' + print : ''), wanted = [];
  const want = (...of) => { if (of[0] && !found.has(key(...of))) { found.set(key(...of), null); wanted.push(of); } };
  // The old keys, written the new way.
  const ref = (name, token) => (name ? { $c: name, ...(token ? { $t: 1 } : {}) } : null);
  const old = (o, from, to, token) => { if (o && o[from]) { o[to] = ref(o[from], token); delete o[from]; } };
  for (const p of lite.perms || []) old(p, 'cardName', 'scryfallData', p.isToken);
  for (const e of lite.exile || []) old(e, 'cardName', 'card');
  for (const pl of lite.players || []) {
    for (const o of [...(pl.commanders || []), ...(pl.emblems || [])]) old(o, 'cardName', 'card');
    old(pl, 'libraryTopName', 'libraryTop');
  }
  for (const o of [...(lite.perms || []), ...(lite.firedAbilities || [])]) {
    if (o.leftSource) old(o.leftSource, 'cardName', 'card', o.leftSource.isToken);
    if (o.linkedCardNames) { o.linkedCards = o.linkedCardNames.map(n => ref(n)); delete o.linkedCardNames; }
  }
  const look = (o) => {
    if (!o || typeof o !== 'object') return;
    if (o.$c) want(o.$c, !!o.$t, o.$p); else Object.values(o).forEach(look);
  };
  look(lite);
  await Promise.all(wanted.map(async (of) => { found.set(key(...of), (await getCard(...of)) || null); }));
  const MISSING = {};
  const put = (o) => {
    if (Array.isArray(o)) return o.map(put).filter(x => x !== MISSING);
    if (!o || typeof o !== 'object') return o;
    if (o.$c) {
      const card = found.get(key(o.$c, !!o.$t, o.$p));
      if (!card && !o.$own) return MISSING;
      const { $c, $t, $p, $x, $own, ...own } = o, out = { ...card, ...own };
      if ($own) for (const k of Object.keys(out)) if (!(k in own) && !CARD_PRINT_KEYS.has(k)) delete out[k];
      for (const k of $x || []) delete out[k];
      return out;
    }
    const out = {};
    for (const k of Object.keys(o)) { const v = put(o[k]); if (v !== MISSING) out[k] = v; }
    return out;
  };
  const data = put(lite);
  data.perms = (data.perms || []).filter(p => p.scryfallData);
  data.exile = (data.exile || []).filter(e => e.card);
  if (data.pics) _picturesForLink(data, true);
  delete data.pics;
  for (const f of data.firedAbilities || []) if (f.leftSource && !f.leftSource.card) delete f.leftSource;
  for (const pl of data.players || []) for (const k of ['commanders', 'emblems']) pl[k] = (pl[k] || []).filter(o => o.card);
  return data;
}
