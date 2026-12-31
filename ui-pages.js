const UTILITY_PAGES = new Set(['tutorial', 'about', 'contact']);

/* Tutorial scenarios: `file` is a serialized board in assets/Scenarios/, restored as the Import-board flow does.
   `card` is the one the question is about: it is the one chosen on the board. The displayed "Scenario N" is the array index + 1. */
const TUTORIAL_SCENARIOS = [
  { file: 'Scenario 1.json', card: "Volrath's Shapeshifter", desc: `Player 1 controls a Volrath's Shapeshifter. The top card of their graveyard is Kenrith, the Returned King. Player 2 controls a Llanowar Elves, then casts Exchange of Words, targeting Llanowar Elves and Volrath's Shapeshifter. What is Volrath's Shapeshifter's base power and toughness?` },
  { file: 'Scenario 2.json', card: "Purphoros, God of the Forge", desc: `Player 1 controls a Purphoros, God of the Forge. Devotion to red is currently four. Player 2 plays a Curious Colossus, targeting Player 1 with the ability. After that resolves, Player 1 plays a Siege-Gang Commander. What is Purphoros' type, and does it have any abilities?` },
  { file: 'Scenario 3.json', card: "Purphoros, God of the Forge", desc: `Player 1 controls a Purphoros, God of the Forge. Devotion to red is currently five. Player 2 plays a Curious Colossus, targeting Player 1 with the ability. After that resolves, Player 1's devotion drops to four. What is Purphoros' type, and does it have any abilities?` },
  { file: 'Scenario 4.json', card: "Saproling", desc: `Player 1 has a Conversion, Blood Moon, Life and Limb, and a Saproling token that entered the battlefield in that order. What are the types of the Saproling token?` },
  { file: 'Scenario 5.json', card: "Saproling", desc: `Building off of Scenario 4, what happens to the Saproling token if you then play a Stomping Ground?` },
  { file: 'Scenario 6.json', card: "Saproling", desc: `Building off of Scenario 4, what happens to the Saproling token if you then play a Watery Grave?` },
];

document.addEventListener('DOMContentLoaded', () => {
  window.addEventListener('hashchange', renderUtilityRoute);
  renderUtilityRoute(null);

  document.getElementById('utility-page-shell')?.addEventListener('click', e => {
    const clipBtn = e.target.closest('.tutorial-video-btn');
    if (clipBtn) { openTutorialClip(clipBtn.dataset.clip); return; }

    const buildBtn = e.target.closest('.scenario-build-btn');
    if (buildBtn) buildScenario(buildBtn.dataset.file, buildBtn);

    // "Back" is the browser's Back when the page was opened from the site
    if (e.target.closest('.utility-back') && _pageOpenedFromSite) { e.preventDefault(); history.back(); }
  });
});

/* Fetch a scenario board file and restore it, then return to the battlefield (as importBoard() in ui-core.js). */
async function buildScenario(file, btn) {
  if (!file) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Building…'; }
  try {
    const res = await fetch('assets/Scenarios/' + encodeURIComponent(file), { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!_openBoardData(data)) throw new Error('Board restore failed');
    closeUtilityPage();              // leave the tutorial page so the built board is visible
    _zoneView = 'battlefield';
    showPhoneView('board');
    hideLandingPage();
    showCardInQuestion(TUTORIAL_SCENARIOS.find(s => s.file === file)?.card);
    renderAll();
    window.scrollTo(0, 0);
  } catch (e) {
    console.error('Scenario build failed:', e);
    _showSBAToast('Could not build this scenario.');
    if (btn) { btn.disabled = false; btn.textContent = 'Build'; }
  }
}

let _pageOpenedFromSite = false;
let _scrollBeforePage = 0;

function renderUtilityRoute(event) {
  const pageId = (window.location.hash || '').replace(/^#/, '').toLowerCase();
  const wasOpen = document.body.classList.contains('utility-page-open');
  if (!UTILITY_PAGES.has(pageId)) {
    closeUtilityPage(false);
    if (wasOpen) window.scrollTo(0, _scrollBeforePage);
    return;
  }
  _pageOpenedFromSite = !!(event && event.oldURL);
  if (!wasOpen) _scrollBeforePage = window.scrollY;

  const shell = document.getElementById('utility-page-shell');
  if (!shell) return;

  shell.innerHTML = getUtilityPageHtml(pageId);
  shell.hidden = false;
  document.body.classList.add('utility-page-open');
  updateUtilityNavState(pageId);

  if (pageId === 'contact') bindContactForm();
  shell.querySelector('.utility-page-title')?.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function closeUtilityPage(clearHash = true) {
  const shell = document.getElementById('utility-page-shell');
  if (shell) {
    shell.hidden = true;
    shell.innerHTML = '';
  }
  document.body.classList.remove('utility-page-open');
  updateUtilityNavState('');

  if (clearHash && window.location.hash) {
    history.pushState('', document.title, window.location.pathname + window.location.search);
    notePlace();
  }
}

function updateUtilityNavState(activePageId) {
  document.querySelectorAll('.header-icon-button[href^="#"]').forEach(link => {
    const pageId = link.getAttribute('href').replace('#', '');
    const isActive = pageId === activePageId;
    link.classList.toggle('active', isActive);
    if (isActive) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function getUtilityPageHtml(pageId) {
  if (pageId === 'contact') return contactPageHtml();
  if (pageId === 'about') return aboutPageHtml();
  return tutorialPageHtml();
}

function utilityPageFrame(kicker, bodyHtml) {
  return `
    <section class="utility-page">
      <header class="utility-page-header">
        <a class="utility-back" href="#">Back</a>
        <h2 class="utility-page-title" tabindex="-1">${kicker}</h2>
      </header>
      ${bodyHtml}
    </section>`;
}

function contactPageHtml() {
  const body = `
    <div class="utility-page-grid utility-page-grid-contact">
      <div class="utility-copy">
        <p>I have done my best to account for all the card interactions I can think of, but given the complexity of Magic and the growing number of cards, it is very likely that I have missed some! If you find that a card or interaction that is not working correctly, you can report it here. When you do so, please include the name of the card(s) that were not working and/or what the expected outcome should be.</p>
      </div>
      <form id="contact-form" class="contact-form" action="https://formsubmit.co/mullimancm@gmail.com" method="POST">
        <input type="text" name="_honey" class="contact-hidden-field" tabindex="-1" autocomplete="off" aria-hidden="true">
        <input type="hidden" name="_subject" value="MTG Layer Inspector bug report">
        <input type="hidden" name="_template" value="box">
        <input type="hidden" name="_captcha" value="false">
        <input id="contact-url" type="hidden" name="_url" value="">

        <label class="contact-field">
          <span>Your message</span>
          <textarea id="contact-message" name="message" rows="10" required placeholder="Card names, what happened, and what you expected instead."></textarea>
        </label>

        <label class="contact-field">
          <span>Reply email <em>(optional)</em></span>
          <input id="contact-reply-email" type="email" name="email" autocomplete="email" placeholder="you@example.com">
        </label>

        <div class="contact-actions">
          <button class="btn-accent contact-send-btn" type="submit">Send</button>
        </div>
        <div id="contact-status" class="contact-status" role="status" aria-live="polite"></div>
      </form>
    </div>`;
  return utilityPageFrame('Report a card interaction', body);
}

function aboutPageHtml() {
  const body = `
    <div class="utility-copy utility-copy-narrow">
      <p>This website was created because the layer system, while absolutely brilliant, can also sometimes be confusing, unintuitive, hard to remember, and very difficult to keep track of. Having a visual aid going layer by layer can be helpful for understanding it. It is designed specifically with MtG players in mind to help educate them about layer interactions and dependencies. It can even help you keep track of boardstates as layer interactions grow!</p>
      <p>This is a passion project for me, and I want to keep it free without ads. Please consider donating to help support me as I continue updating and maintaining the website!</p>
      <header class="utility-page-header" style="margin-top:32px">
        <h2 class="utility-page-title">A word of thanks</h2>
      </header>
      <p>This would not be possible if it were not for the excellent dependency tutorial made by Isaac King from Outside the Asylum. His article, Step by Step Dependency, is what taught me how to read layers and helped me work out the logic of the website. He also provided excellent scenarios that I used to test and troubleshoot the website. His other website, RulesGuru, was also very handy for this.</p>
      <p>Thank you as well to Attack on Cardboard for the great layers videos and clarifications. He brings up great examples of tricky rules interactions, and his videos were always well presented and articulated.</p>
      <p>Lastly, a great big thank you to u/Judge_Todd and other members of r/MTGRules for their incredible patience when teaching me some of the more niche rule and layer interactions. It took me a very long time to figure out some interactions, and they helped me through it all.</p>
    </div>`;
  return utilityPageFrame('Why this exists', body);
}

/* The clips in assets/tutorial/: [label, file, width / height]. */
const TUTORIAL_CLIPS = {
  ruling:    ['Check a ruling', 'check-a-ruling.mp4', 1 / 2],
  computer:  ['On a computer', 'on-a-computer.mp4', 1280 / 760],
  target:    ['Choose a target', 'choose-a-target.mp4', 1 / 2],
  hold:      ['Hold a card over another', 'hold-a-card-over-another.mp4', 1 / 2],
  mutate:    ['Mutate', 'mutate.mp4', 1 / 2],
  order:     ['Change the order', 'change-the-order.mp4', 1 / 2],
  zone:      ['Look at another zone', 'look-at-another-zone.mp4', 1 / 2],
  commander: ['Commander and eminence', 'commander-and-eminence.mp4', 1 / 2],
};

function _tutorialVideoButtons(...clips) {
  return `<div class="tutorial-videos">${clips.map(id =>
    `<button class="tutorial-video-btn" type="button" data-clip="${id}">${TUTORIAL_CLIPS[id][0]}</button>`).join('')}</div>`;
}

function _tutorialScenarioItems() {
  return TUTORIAL_SCENARIOS.map((s, i) => `
          <li>
            <div class="tutorial-scenario-head">
              <strong>Scenario ${i + 1}</strong>
              <button class="scenario-build-btn" type="button" data-file="${escapeAttr(s.file)}">Build</button>
            </div>
            ${s.desc}
          </li>`).join('');
}

function tutorialPageHtml() {
  const section = (title, html, cls = '') => `
      <section class="tutorial-section${cls}">
        <h3>${title}</h3>
        ${html}
      </section>`;
  const body = `
    <div class="tutorial-layout">${[
    section('Check a ruling', `
        <p>Search for each card and choose it, in the order the cards entered the battlefield. Press Examine, then press a card. On a phone, the top of the screen says what the card is now and which layers changed it. Press the card again, or pull that line down, to see why, and push it back up for the board.</p>
        ${_tutorialVideoButtons('ruling')}`),
    section('Read the layers', `
        <p>The result is at the top. Under it the layers run from 7 down to 1, so read from the bottom up to follow the rules. A layer that changed something says how many effects did it. Press it to see which ones. If one effect had to wait for another, a note says so, and the question mark beside it explains why.</p>
        ${_tutorialVideoButtons('computer')}`),
    section('Add more cards', `
        <p>On a phone, press "Add a card" on the board. On a computer, use the search box on the left. Tick Search tokens to find tokens. A spell goes on the board like any other card.</p>`),
    section('Targets, modes and abilities', `
        <p>On a phone, a spell or ability asks for its targets as soon as you add it. To change them later, hold the card. On a computer, the lists are beside the card's name in Timestamp order.</p>
        <p>On a phone, an ability you can use is a button in the card's details: press the ability itself to trigger or activate it.</p>
        <p>Counters, tapping, attacking and turning face down are in the card's menu: hold the card still on a phone, or right-click it on a computer. On a computer, its abilities are there too.</p>
        ${_tutorialVideoButtons('target')}`),
    section('Hold a card over another', `
        <p>Hold a card for a moment, or drag it with a mouse, and move it over another card. It shows what it will do there: attach, bestow, mutate, target or copy. Let go to do it. On a phone, hold it near the top or bottom edge to reach a card further up or down. For mutate, the upper half of the card puts yours on top and the lower half puts it underneath.</p>
        ${_tutorialVideoButtons('hold', 'mutate')}`),
    section('Change the order', `
        <p>Under Timestamp order, the earliest card is at the top. Drag a card by its handle to move it. On a phone, pull up Timestamps at the foot of the screen and move the cards themselves: the first one is the earliest. You can also drop a card on the left or right side of another one on the battlefield.</p>
        ${_tutorialVideoButtons('order')}`),
    section('Zones and players', `
        <p>The button above the players names the zone you are looking at. Press it to choose another, and any card you add goes there. Commanders, emblems and dungeons go in the command zone. Exile shows every player's cards. To move a card, hold it over that button and drop it on a zone.</p>
        <p>Press the plus to add a player.</p>
        ${_tutorialVideoButtons('zone', 'commander')}`),
    section('Life totals and other game state', `
        <p>Press the player's name above the board, the one with the life total and the small arrow beside it. There you can change life, cards in hand, whose turn it is, poison and experience counters, the monarch, the initiative and more.</p>
        <p>With more than one player, the first press on a name shows that player's side of the board, and the next one opens their life total and the rest.</p>`),
    section('Save, share and start again', `
        <p>Undo and Redo are above the board. The gear beside them opens the options, which can save the board to a file, copy a link to it, hide fired abilities, or start a new board.</p>`),
    section('Keyboard shortcuts', `
        <p>These work while you are not typing and no pop-up is open. Press the question-mark key to see them at any time.</p>
        <table class="shortcuts-help-table tutorial-shortcuts-table">
          <tr><td><kbd>/</kbd></td><td>Card search</td></tr>
          <tr><td><kbd>c</kbd></td><td>Clear the board</td></tr>
          <tr><td><kbd>h</kbd></td><td>Show or hide fired abilities</td></tr>
          <tr><td><kbd>t</kbd></td><td>Tap or untap the selected card</td></tr>
          <tr><td><kbd>f</kbd></td><td>Transform the selected card</td></tr>
          <tr><td><kbd>a</kbd></td><td>Mark the selected creature as attacking</td></tr>
          <tr><td><kbd>b</kbd></td><td>Mark the selected creature as blocking</td></tr>
          <tr><td><kbd>Delete</kbd></td><td>Remove the selected card</td></tr>
          <tr><td><kbd>Ctrl+Z</kbd></td><td>Undo the last change to the board (Cmd+Z on a Mac)</td></tr>
          <tr><td><kbd>Ctrl+Shift+Z</kbd></td><td>Redo (or Ctrl+Y)</td></tr>
          <tr><td><kbd>Esc</kbd></td><td>Close a dialog or clear search</td></tr>
        </table>`, ' tutorial-shortcuts'),
    section('Practice scenarios', `
        <p>Work out the answer first, then press Build to see it on the board.</p>
        <ol class="tutorial-scenarios">${_tutorialScenarioItems()}</ol>
        <p class="tutorial-scenarios-footer">Want more scenarios? Check out <a href="https://rulesguru.org" target="_blank" rel="noopener noreferrer">RulesGuru's website</a> for more!</p>`),
  ].join('')}
    </div>`;
  return utilityPageFrame('How to use', body);
}

/* A clip in a pop-up. It has a history entry of its own, so that Back closes it and stays on the page (ui-nav.js). */
function openTutorialClip(id) {
  const [label, file, shape] = TUTORIAL_CLIPS[id];
  const close = () => {
    const open = document.getElementById('tutorial-clip');
    if (!open) return;
    open.querySelector('video').pause();
    open.remove();
    if (!_navApplying) history.back();
  };
  const { modal } = _openDialog('tutorial-clip', 'modal clip-modal', `
    <div class="modal-header"><h3>${label}</h3><button class="modal-close" aria-label="Close">${uiIcon('close')}</button></div>
    <video src="assets/tutorial/${file}" style="--shape:${shape}" controls muted playsinline></video>`, '', close);
  history.pushState(history.state, '');
  modal.querySelector('video').play().catch(() => {});
}

function bindContactForm() {
  const form = document.getElementById('contact-form');
  const message = document.getElementById('contact-message');
  const status = document.getElementById('contact-status');
  const pageUrl = document.getElementById('contact-url');
  if (!form || !message || !status) return;
  if (pageUrl) pageUrl.value = window.location.href;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();

    if (!message.value.trim()) {
      status.className = 'contact-status error';
      status.textContent = 'Please add a message before sending.';
      message.focus();
      return;
    }

    if (form.elements._honey.value) return;

    const submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    status.className = 'contact-status';
    status.textContent = 'Sending...';

    const payload = new FormData(form);

    try {
      const response = await fetch('https://formsubmit.co/ajax/mullimancm@gmail.com', {
        method: 'POST',
        headers: { 'Accept': 'application/json' },
        body: payload
      });
      if (!response.ok) throw new Error('Email service rejected the request.');

      form.reset();
      if (pageUrl) pageUrl.value = window.location.href;
      status.className = 'contact-status success';
      status.textContent = 'Sent. Thank you for reporting it!';
    } catch (err) {
      status.className = 'contact-status error';
      status.textContent = 'This browser could not send the message directly. Please try again in a moment.';
    } finally {
      submitButton.disabled = false;
    }
  });
}
