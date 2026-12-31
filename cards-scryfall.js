/* cards-scryfall.js — Scryfall API search + card fetch. */

/* [KEY: SCRYFALL] */
let _scryfallNextPage = null;
let _scryfallLastResults = [];
let _scryfallFailed = false;     // the last search got no answer (no connection, Scryfall down), not "no such card"
let _scryfallSearchNo = 0;

/* A search for a card's name, with none of Scryfall's syntax in it. */
function _isNameSearch(query) { return /^[\p{L}\p{N}\s',.!?&\/\u2019-]+$/u.test(query); }

/* The cards of a name search in the order they are likely meant: the name itself, names with a word that starts
   so ("bolt": Lightning Bolt before Boltwave), the rest; the most played first in each. */
function _rankByName(cards, query) {
  const plain = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f\u2019',.!?-]/g, '').toLowerCase().trim();
  const q = plain(query);
  const place = (card) => {
    const names = [card.name, ...(card.name || '').split(' // ')].map(plain);
    return names.includes(q) ? 0 : names.some(n => (' ' + n).includes(' ' + q)) ? 1 : 2;
  };
  return cards.map(card => ({ card, at: place(card), played: card.edhrec_rank || Infinity }))
    .sort((a, b) => a.at - b.at || (a.played === b.played ? 0 : a.played - b.played)).map(r => r.card);
}

function scryfallSearchFailed() { return _scryfallFailed; }

/* One request to Scryfall: { ok, status, data }. It throws where no answer comes, within ten seconds at most. */
const SCRYFALL_WAIT = 10000;
async function _askScryfall(url) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), SCRYFALL_WAIT);
  try {
    const res = await fetch(url, { signal: stop.signal });
    return { ok: res.ok, status: res.status, data: res.ok ? await res.json() : null };
  } finally { clearTimeout(timer); }
}
/* (No answer that says anything of the card: Scryfall is down, or refuses.) */
function _scryfallRefused(status) { return status >= 500 || status === 429 || status === 403; }

async function searchScryfall(query, opts = {}) {
  const { loadMore = false, searchTokens = false } = opts;
  let url;
  if (loadMore && _scryfallNextPage) url = _scryfallNextPage;
  else {
    const q = searchTokens ? `is:token ${query}` : query;
    url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&order=name&unique=cards`;
    _scryfallLastResults = [];
    _scryfallNextPage = null;
  }
  const no = ++_scryfallSearchNo;
  _scryfallFailed = false;
  try {
    const res = await _askScryfall(url);
    if (no !== _scryfallSearchNo) return [];      // (typed on meanwhile: this answer is not the list's)
    if (!res.ok) {
      _scryfallFailed = _scryfallRefused(res.status);
      // A name with a slip in it ("Opalecence"): the one card Scryfall takes it for.
      if (res.status === 404 && !loadMore && !searchTokens && _isNameSearch(query)) {
        const card = await fetchCardByName(query);
        if (card && no === _scryfallSearchNo) _scryfallLastResults = [card];
      }
      return _scryfallLastResults;
    }
    const data = res.data;
    const found = data.data || [];
    const newCards = _isNameSearch(query) ? _rankByName(found, query) : found;
    for (const card of newCards) learnTypesFromCard(card);   // a new set's types, before a card of it is added
    _scryfallNextPage = data.has_more ? data.next_page : null;
    _scryfallLastResults = loadMore ? [..._scryfallLastResults, ...newCards] : newCards;
    return _scryfallLastResults;
  } catch (e) {
    console.error('Scryfall search failed:', e);
    if (no === _scryfallSearchNo) _scryfallFailed = true;
    return _scryfallLastResults;
  }
}

function hasMoreScryfallResults() { return !!_scryfallNextPage; }

/* The card of a name, null when there is none. It throws when Scryfall can't be reached or refuses. */
async function lookUpCard(name) {
  const res = await _askScryfall(`https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(name)}`);
  if (_scryfallRefused(res.status)) throw new Error('Scryfall ' + res.status);
  if (!res.ok) return null;
  learnTypesFromCard(res.data);
  return res.data;
}

async function fetchCardByName(name) {
  try { return await lookUpCard(name); }
  catch (e) {
    console.error('Scryfall fetch failed:', e);
    return null;
  }
}

/* As lookUpCard, for a token. (Not through searchScryfall, where a later search takes the place of the one before: a board has many tokens.) */
async function lookUpToken(name) {
  const res = await _askScryfall(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(`is:token !"${name}"`)}&order=name&unique=cards`);
  if (_scryfallRefused(res.status)) throw new Error('Scryfall ' + res.status);
  const results = res.ok ? res.data.data || [] : [];
  for (const card of results) learnTypesFromCard(card);
  // Prefer a single-faced token whose name matches exactly
  const exact = results.find(c => c.name === name);
  if (exact) return exact;
  // For DFC tokens (e.g. "Illusion // Saproling"), hoist the matching face's image_uris
  for (const c of results) {
    if (!c.card_faces) continue;
    const face = c.card_faces.find(f => f.name === name);
    if (face && face.image_uris) return { ...c, name: face.name, image_uris: face.image_uris };
  }
  return results[0] || null;
}

/* Every printing of a card, newest first, a page at a time: { prints, next }. A card printed on both sides of itself (Secret Lair's reversible cards) is
   two printings, each with an id of its own ("<id>/1"). It throws when Scryfall can't be reached. */
async function printingsOf(card, next) {
  const id = card.oracle_id || (card.card_faces || [{}])[0].oracle_id;
  const res = await _askScryfall(next || `https://api.scryfall.com/cards/search?q=${encodeURIComponent((id ? 'oracleid:' + id : `!"${card.name}"`) + ' include:extras')}&unique=prints&order=released`);
  if (!res.ok) throw new Error('Scryfall ' + res.status);
  return { prints: (res.data.data || []).flatMap(p => _printsOn(p, card)), next: res.data.has_more ? res.data.next_page : null };
}
function _printsOn(print, card) {
  if (print.layout === 'reversible_card') return print.card_faces.filter(f => f.image_uris).map((f, i) => ({ ...print, ...f, layout: undefined, card_faces: undefined, id: print.id + (i ? '/' + i : '') }));
  if (print.image_uris) return [print];
  const face = (print.card_faces || []).find(f => f.name === card.name && f.image_uris);      // (a token on one side of another)
  return card.card_faces || !face ? ((print.card_faces || [])[0] || {}).image_uris ? [print] : [] : [{ ...print, image_uris: face.image_uris }];
}
/* A card in the printing with that id, as it is where there is no answer. */
async function inPrinting(card, id) {
  if (!card || !id) return card;
  try {
    const [real, side] = id.split('/'), res = await _askScryfall('https://api.scryfall.com/cards/' + encodeURIComponent(real));
    const print = res.ok && _printsOn(res.data, card)[+side || 0];
    return print ? cardInPrinting(card, print) : card;
  } catch (e) { return card; }
}
