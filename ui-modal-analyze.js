/* ui-modal-analyze.js — "Analyze abilities" popup (card menu "Analyze"): the inverse of the main inspector.
   Given ONE ability, which CR 613 layer does each part of it apply in, and which does it start in.

   Left pane: card image + oracle text, each ability clickable. Right pane: the selected ability broken into
   per-layer rows, color-matched to the highlighted fragments, hover-linked.

   Only the drawing: which effects a line makes comes from analyzeAbilities (cards-analyze.js). Fragment location is
   best-effort: a phrase that can't be located still gets its layer row, without an inline highlight. */

function _aaLayerIndex(layerId) {
  const i = LAYERS.findIndex(l => l.id === layerId);
  return i === -1 ? 999 : i;
}
function _aaLayerName(layerId) {
  const l = LAYER_MAP[layerId];
  return l ? l.name : layerId;
}

let _aaState = null;

function openAnalyzeAbilities(permId) {
  const perm = Battlefield.getPermById(permId);
  if (!perm || perm.isManualEffect) return;

  closeAnalyzeAbilities();
  const abilities = analyzeAbilities(perm);
  // The first ability with a layer breakdown, else the first one-shot ability
  let selectedIdx = abilities.findIndex(a => a.effects.length > 0 || a.emblem.length > 0);
  if (selectedIdx === -1) selectedIdx = abilities.findIndex(a => a.kind);
  _aaState = { perm, abilities, selectedIdx };

  const overlay = _createModalOverlay('analyze-modal-overlay', closeAnalyzeAbilities);
  overlay.innerHTML = _modalShell({
    title: `Analyze — ${escapeHtml(perm.name)}`,
    closeFn: 'closeAnalyzeAbilities',
    bodyId: 'aa-modal-body',
    body: `
      <p class="aa-intro">Each part of an ability is grouped by the layer it applies in. ${isPhoneLayout() ? 'Tap a part to link it with its layer.' : 'Hover either side to link them.'}</p>
      <div class="aa-split">
        <div class="aa-pane-left">
          ${perm.imageUri ? `<img src="${escapeAttr(perm.imageUri)}" alt="${escapeAttr(perm.name)}" class="aa-card-img">` : ''}
          <div class="aa-text" id="aa-text-container"></div>
        </div>
        <div class="aa-pane-right" id="aa-breakdown-container"></div>
      </div>`,
    footer: `<button class="btn" onclick="closeAnalyzeAbilities()">Close</button>`,
  });
  document.body.appendChild(overlay);

  _aaRenderText();
  _aaRenderBreakdown();
  _aaBindHoverLinks(overlay);
}

function closeAnalyzeAbilities() {
  document.getElementById('analyze-modal-overlay')?.remove();
  _aaState = null;
}

/* Find the quoted granted-ability span (handles straight and curly quotes). */
function _aaFindQuoted(text, ability) {
  const probe = ability.slice(0, 20).toLowerCase();
  if (!probe) return null;
  const idx = text.toLowerCase().indexOf(probe);
  if (idx === -1) return null;
  const QUOTE = /["“”‘’]/;
  let s = idx;
  for (let i = idx - 1; i >= 0 && idx - i <= 3; i--) {
    if (QUOTE.test(text[i])) { s = i; break; }
  }
  let e = text.length;
  const from = Math.min(text.length, idx + Math.max(probe.length, ability.length - 4));
  for (let i = from; i < text.length; i++) {
    if (QUOTE.test(text[i])) { e = i + 1; break; }
  }
  return [s, e];
}

/* Fragment location: best-effort char range(s) within an ability for an effect. */
function _aaLocateFragments(text, eff) {
  const ranges = [];
  const p = eff.params || {};
  const lc = text.toLowerCase();

  const pushRe = (re) => {
    const m = re.exec(text);
    if (m && m[0].length) { ranges.push([m.index, m.index + m[0].length]); return true; }
    return false;
  };
  const pushWord = (word) => {
    if (!word) return false;
    const idx = lc.indexOf(String(word).toLowerCase());
    if (idx !== -1) { ranges.push([idx, idx + String(word).length]); return true; }
    return false;
  };

  switch (eff.type) {
    case EFFECT_TYPE.SET_PT:
    case EFFECT_TYPE.MODIFY_PT:
    case EFFECT_TYPE.CDA_PT:
      pushRe(/[+\-]?[\dX]+\/[+\-]?[\dX]+/) || pushRe(/(?:base )?power and toughness[^.]*/i) || pushRe(/power|toughness/i);
      break;

    case EFFECT_TYPE.ADD_COUNTERS:
      pushRe(/[+\-]?\d+\/[+\-]?\d+\s+counters?/i) || pushRe(/[+\-]?[\dX]+\/[+\-]?[\dX]+/) || pushRe(/(?:base )?power and toughness[^.]*/i) || pushRe(/power|toughness/i);
      break;

    case EFFECT_TYPE.KEYWORD_COUNTER:
      pushRe(new RegExp('\\b' + String(p.keyword || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+counters?', 'i')) || pushWord(p.keyword);
      break;

    case EFFECT_TYPE.SWITCH_PT:
      pushRe(/switch[^.]*?power and toughness/i) || pushRe(/power and toughness/i);
      break;

    case EFFECT_TYPE.ADD_TYPE: {
      if (p.gainsAllCreatureTypes) { pushRe(/(?:every|all) creature types?/i) || pushWord('changeling'); break; }
      if (p.gainsAllLandTypes) { pushRe(/(?:every|all) (?:basic |nonbasic )?land types?/i); break; }
      const words = [...(p.subtypes || []), ...(p.types || []), ...(p.supertypes || [])];
      let minI = Infinity, maxI = -1;
      for (const w of words) {
        const idx = lc.indexOf(String(w).toLowerCase());
        if (idx !== -1) { minI = Math.min(minI, idx); maxI = Math.max(maxI, idx + String(w).length); }
      }
      if (maxI !== -1) {
        // Extend through a trailing "in addition to its other types"
        const m = /in addition to its other types/i.exec(text.slice(maxI));
        if (m && m.index <= 6) maxI = maxI + m.index + m[0].length;
        ranges.push([minI, maxI]);
      }
      break;
    }

    case EFFECT_TYPE.REMOVE_TYPE:
      pushRe(/loses all (?:creature )?(?:sub)?types/i) || pushRe(/is no longer [^.,]*/i);
      break;

    case EFFECT_TYPE.SET_TYPE:
      pushRe(/becomes? an? [^.,;]*/i);
      break;

    case EFFECT_TYPE.ADD_ABILITY: {
      const ab = String(p.ability || '').trim();
      if (/^(?:when|whenever|at|\{)/i.test(ab)) {
        const q = _aaFindQuoted(text, ab);
        if (q) ranges.push(q); else pushWord(ab.split(/[.,]/)[0]);
      } else {
        // Keyword(s), also "protection from X" / "hexproof from X"
        if (!pushWord(ab)) pushWord(ab.split(/\s+from\s+/i)[0]);
      }
      break;
    }

    case EFFECT_TYPE.REMOVE_ABILITIES:
      pushRe(/loses? all abilities/i);
      break;

    case EFFECT_TYPE.SET_COLOR:
    case EFFECT_TYPE.ADD_COLOR:
      (p.colors || []).forEach(c => pushWord(_aaColorName(c)));
      break;

    case EFFECT_TYPE.COPY:
      pushRe(/(?:becomes?|enters?(?:\s+the\s+battlefield)?)\s+(?:as\s+)?a copy of[^.]*/i);
      break;

    case EFFECT_TYPE.CONTROL:
      pushRe(/gains? control of[^.]*/i) || pushRe(/gain control/i);
      break;

    case EFFECT_TYPE.SET_NAME:
      pushRe(/name(?:'s| is)? [^.,]*/i);
      break;

    default:
      break;
  }
  return ranges;
}

function _aaRenderText() {
  const { abilities, selectedIdx } = _aaState;
  const container = document.getElementById('aa-text-container');
  if (!container) return;
  let html = '';
  abilities.forEach((b, i) => {
    const hasEff = b.effects.length > 0 || b.emblem.length > 0;
    const clickable = !!b.kind;
    const isSel = i === selectedIdx;
    const cls = ['aa-ability'];
    cls.push(hasEff ? 'aa-ability-layered' : (b.kind ? 'aa-ability-nonlayer' : 'aa-ability-plain'));
    if (isSel) cls.push('aa-ability-selected');
    const onclick = clickable ? ` role="button" tabindex="0" aria-pressed="${isSel}" onclick="_aaSelectAbility(${i})"` : '';
    const inner = (hasEff && isSel) ? _aaRenderFragments(b) : escapeHtml(b.text);
    html += `<div class="${cls.join(' ')}"${onclick}>${inner}</div>`;
  });
  container.innerHTML = html;
}

/* One ability's text with non-overlapping colored fragment spans (overlaps resolved longest-first, then earliest). */
function _aaRenderFragments(block) {
  const text = block.text;
  const raw = [];
  block.effects.forEach(eff => {
    _aaLocateFragments(text, eff).forEach(([s, e]) => {
      if (e > s) raw.push({ s, e, layer: eff.layer, eff });
    });
  });
  raw.sort((a, b) => (b.e - b.s) - (a.e - a.s) || a.s - b.s);
  const accepted = [];
  for (const r of raw) if (!accepted.some(a => r.s < a.e && a.s < r.e)) accepted.push(r);
  accepted.sort((a, b) => a.s - b.s);

  let html = '', pos = 0;
  for (const r of accepted) {
    if (r.s > pos) html += escapeHtml(text.slice(pos, r.s));
    html += `<span class="aa-frag" data-eff="${escapeAttr(r.eff.id)}" data-layer="${escapeAttr(r.layer)}">${escapeHtml(text.slice(r.s, r.e))}</span>`;
    pos = r.e;
  }
  if (pos < text.length) html += escapeHtml(text.slice(pos));
  return html;
}

function _aaSelectAbility(i) {
  if (!_aaState) return;
  _aaState.selectedIdx = i;
  _aaRenderText();
  _aaRenderBreakdown();
}

function _aaRenderBreakdown() {
  const { abilities, selectedIdx } = _aaState;
  const container = document.getElementById('aa-breakdown-container');
  if (!container) return;

  const block = abilities[selectedIdx];
  const kind = block && { triggered: 'triggered ability', activated: 'activated ability', replacement: 'replacement effect', chapter: 'chapter ability', spell: 'spell' }[block.kind];
  if (!block || !block.effects.length && !block.emblem.length) {
    container.innerHTML = kind
      ? `<div class="aa-empty"><strong>One-shot effect, no layer.</strong><br>This ${kind} resolves as a one-time action (drawing cards, gaining life, moving a card between zones, and the like). It doesn't create a continuous effect, so it never enters the CR 613 layer system.</div>`
      : `<div class="aa-empty">Select an ability to see which CR 613 layer each part of it applies in.</div>`;
    return;
  }
  container.innerHTML =
    (block.effects.length ? (kind ? `<div class="aa-resolve-note">When this ${kind} resolves, it creates a continuous effect that applies in:</div>` : '') + _aaLayerRows(block.effects) : '') +
    (block.emblem.length ? `<div class="aa-resolve-note">When this ${kind || 'ability'} resolves, it gives an emblem. The emblem's own ability applies in:</div>` + _aaLayerRows(block.emblem) : '');
}

/* What `effects` do, by layer, with the layer they begin in. */
function _aaLayerRows(effects) {
  const byLayer = new Map();
  effects.forEach(eff => {
    if (!byLayer.has(eff.layer)) byLayer.set(eff.layer, []);
    byLayer.get(eff.layer).push(eff);
  });
  const layerIds = [...byLayer.keys()].sort((a, b) => _aaLayerIndex(a) - _aaLayerIndex(b));
  const startLayer = layerIds[0];
  let html = `<div class="aa-start-note">Begins at
    <span class="layer-badge aa-start-badge" data-layer="${escapeAttr(startLayer)}">Layer ${escapeHtml(startLayer)}</span></div>`;

  for (const lid of layerIds) {
    const cr = LAYER_MAP[lid] ? LAYER_MAP[lid].cr : '';
    const rows = byLayer.get(lid).map(eff =>
      `<div class="aa-eff-line" data-eff="${escapeAttr(eff.id)}" data-layer="${escapeAttr(lid)}">${escapeHtml(capitalizeFirst(_aaDescribeEffect(eff)))}</div>`
    ).join('');
    html += `<div class="aa-layer-row" data-layer="${escapeAttr(lid)}">
      <div class="aa-layer-head">
        <span class="layer-badge">${escapeHtml(lid)}</span>
        <span class="aa-layer-name">${escapeHtml(_aaLayerName(lid))}</span>
        ${cr ? `<span class="layer-cr">${escapeHtml(cr)}</span>` : ''}
      </div>
      <div class="aa-layer-effects">${rows}</div>
    </div>`;
  }
  return html;
}

/* Hover-linking between fragments (left) and layer rows (right). */
function _aaClearActive(scope) {
  scope.querySelectorAll('.aa-active').forEach(n => n.classList.remove('aa-active'));
  scope.querySelectorAll('.aa-lit').forEach(n => n.classList.remove('aa-lit'));
}

function _aaBindHoverLinks(overlay) {
  const scope = overlay.querySelector('.modal-body') || overlay;
  const esc = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : String(v).replace(/"/g, '\\"'));

  // Hovering a phrase on the left, or a layer row / start badge on the right, lights the whole layer: every
  // phrase of it on the left, and its color on the right (row, and the "Begins at" badge for the start layer)
  const activateLayer = (layer) => {
    _aaClearActive(scope);
    if (layer == null) return;
    scope.querySelectorAll(`.aa-frag[data-layer="${esc(layer)}"]`)
      .forEach(n => n.classList.add('aa-active'));
    scope.querySelector(`.aa-layer-row[data-layer="${esc(layer)}"]`)?.classList.add('aa-lit');
    scope.querySelector(`.aa-start-badge[data-layer="${esc(layer)}"]`)?.classList.add('aa-lit');
  };

  const TRIGGERS = '.aa-frag, .aa-layer-row, .aa-start-badge';
  scope.addEventListener('mouseover', (e) => {
    const el = e.target.closest(TRIGGERS);
    _aaClearActive(scope);
    if (el) activateLayer(el.getAttribute('data-layer'));
  });

  scope.addEventListener('mouseout', (e) => {
    if (e.target.closest(TRIGGERS)) _aaClearActive(scope);
  });
}
