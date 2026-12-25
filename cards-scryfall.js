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
    const res = await fetch(url);
    if (no !== _scryfallSearchNo) return [];      // (typed on meanwhile: this answer is not the list's)
    if (!res.ok) {
      _scryfallFailed = res.status >= 500 || res.status === 429;
      // A name with a slip in it ("Opalecence"): the one card Scryfall takes it for.
      if (res.status === 404 && !loadMore && !searchTokens && _isNameSearch(query)) {
        const card = await fetchCardByName(query);
        if (card && no === _scryfallSearchNo) _scryfallLastResults = [card];
      }
      return _scryfallLastResults;
    }
    const data = await res.json();
    if (no !== _scryfallSearchNo) return [];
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

async function fetchCardByName(name) {
  const url = `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(name)}`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const card = await res.json();
    learnTypesFromCard(card);
    return card;
  } catch (e) {
    console.error('Scryfall fetch failed:', e);
    return null;
  }
}

async function fetchTokenByName(name) {
  const results = await searchScryfall(`!"${name}"`, { searchTokens: true });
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
