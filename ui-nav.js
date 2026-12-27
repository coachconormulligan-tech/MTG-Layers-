/* ui-nav.js — the browser's Back button (and the swipe from the screen's edge) inside the site.

   Each place has an entry in the browser's history: the start page, the board, and on a phone what opens over the board
   (the layers, the timestamps, the card search), which is one step from it. Back closes an open menu or pop-up first, then goes one place back, and
   leaves the site only from the page it was opened on. The pages of the header (#tutorial, ...) are ordinary hash
   entries of their own (ui-pages.js); theirs hold no place.
   notePlace() is called wherever the place changes (showPhoneView, showLandingPage, hideLandingPage). */

/* [KEY: NAV] */
let _navReady = false;      // nothing is noted while the page loads
let _navBack = false;       // a step back of the site's own is under way
let _navApplying = false;   // the browser has moved, and the page is following it

function _currentPlace() {
  if (document.body.classList.contains('landing-active')) return 'start';
  return isPhoneLayout() ? _phoneView : 'board';
}

function notePlace() {
  if (!_navReady || _navBack || _navApplying || document.getElementById('tour-overlay')) return;
  const now = _currentPlace(), beside = (place) => place === 'layers' || place === 'timestamps' || place === 'search';
  let was = history.state && history.state.place;
  // An entry with no place yet (a shared link's) is the board, for a view beside it.
  if (!was) { was = beside(now) ? 'board' : now; history.replaceState({ place: was }, ''); }
  if (now === was) return;
  const besideBoard = beside(was);
  if (besideBoard && now === 'board') { _navBack = true; history.back(); }
  else if (besideBoard && now !== 'start') history.replaceState({ place: now }, '');
  else history.pushState({ place: now }, '');
}

function _goToPlace(place) {
  _navApplying = true;
  try {
    if (place === 'start') { if (_currentPlace() !== 'start') showLandingPage(); }
    else {
      if (_currentPlace() === 'start') openBoardFromStart();
      showPhoneView(place);
    }
  } finally { _navApplying = false; }
}

function _onHistoryMove() {
  if (_navBack) { _navBack = false; notePlace(); return; }   // (the place may have changed again meanwhile)
  const onPage = UTILITY_PAGES.has(location.hash.slice(1).toLowerCase());
  const pageOpen = document.body.classList.contains('utility-page-open');
  _navApplying = true;
  const closed = dismissTopmost();
  _navApplying = false;
  if (closed && !onPage && !pageOpen) { history.pushState({ place: _currentPlace() }, ''); return; }
  if (onPage) return;
  const place = history.state && history.state.place;
  if (place) _goToPlace(place);
  else history.replaceState({ place: _currentPlace() }, '');
}

document.addEventListener('DOMContentLoaded', () => {
  if (!UTILITY_PAGES.has(location.hash.slice(1).toLowerCase())) history.replaceState({ place: _currentPlace() }, '');
  history.scrollRestoration = 'manual';   // the site puts each place where it was
  _navReady = true;
  window.addEventListener('popstate', _onHistoryMove);
});
/* [END: NAV] */
