/* ui-sticker-art.js — shows a sticker as the sticker itself: its piece of Scryfall's image of the sheet it comes from,
   cut along its own edge. Where each one is on its sheet is in ui-sticker-sheets.js. */

/* [KEY: STICKER-ART] */
const STICKER_SHEET_W = 672, STICKER_SHEET_H = 936;
const STICKER_PT_PLACES = [[325, 830, 132, 66], [516, 830, 132, 66]];

/* Where a sticker is on its sheet: { id, x, y, w, h, outline }, or null when its sheet is not known. */
function _stickerPlace(s) {
  const sheet = STICKER_SHEET_ART[s.sheet];
  if (!sheet) return null;
  const [id, names, abilities, pts, arts] = sheet;
  let box = null;
  if (s.kind === 'art') {
    const outline = arts[s.art || 0].split(' ').map(p => p.split(',').map(Number));
    const xs = outline.map(p => p[0]), ys = outline.map(p => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { id, x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, outline };
  }
  if (s.kind === 'name') {
    const words = s.sheet.split(/\s+/);
    box = names[s.text === words[0] ? 0 : s.text === words[words.length - 1] ? 2 : 1];
  } else if (s.kind === 'ability') box = (abilities.find(a => s.text.startsWith(a[0])) || abilities[0]).slice(1);
  else if (s.kind === 'pt') box = STICKER_PT_PLACES[pts.indexOf(`${s.power}/${s.toughness}`) === 1 ? 1 : 0];
  return box && { id, x: box[0], y: box[1], w: box[2], h: box[3] };
}

/* The sticker at its real size beside a card: --sheet-w is the width the whole sheet would have, which is a card's width.
   A sticker of no known sheet is the ticket printed on the sheets. */
function stickerArtHtml(s) {
  const label = escapeAttr(stickerLabel(s));
  const p = _stickerPlace(s);
  if (!p) return `<span class="sticker-art" role="img" aria-label="${label}" title="${label}">${stickerTicketSvg()}</span>`;
  const pct = (n) => +n.toFixed(2) + '%';
  const clip = p.outline ? `clip-path:polygon(${p.outline.map(([x, y]) => pct((x - p.x) / p.w * 100) + ' ' + pct((y - p.y) / p.h * 100)).join(',')});` : '';
  return `<span class="sticker-art" role="img" aria-label="${label}" title="${label}"><span class="sticker-art-cut sticker-art-${s.kind}" style="`
    + `width:calc(var(--sheet-w) * ${(p.w / STICKER_SHEET_W).toFixed(4)});aspect-ratio:${p.w}/${p.h};`
    + `background-image:url(https://cards.scryfall.io/large/front/${p.id[0]}/${p.id[1]}/${p.id}.jpg);`
    + `background-size:${pct(STICKER_SHEET_W / p.w * 100)} ${pct(STICKER_SHEET_H / p.h * 100)};`
    + `background-position:${pct(p.x / (STICKER_SHEET_W - p.w) * 100)} ${pct(p.y / (STICKER_SHEET_H - p.h) * 100)};${clip}"></span></span>`;
}

/* The stickers on a battlefield card, stuck over its art. The power and toughness sticker that sets what the card now is
   goes where it does on the table: over the power/toughness box. */
function cardStickersHtml(perm, fs) {
  const stickers = perm.stickers || [];
  if (!stickers.length) return '';
  const open = `onclick="event.stopPropagation();openStickerModal('${escapeAttr(perm.id)}')"`;
  const isCreature = !!fs && (fs.types || []).includes('Creature');
  const onBox = stickers.filter(s => s.kind === 'pt' && isCreature && s.power === fs.power && s.toughness === fs.toughness).pop();
  const rest = stickers.filter(s => s !== onBox);
  return (rest.length ? `<div class="bf-stickers">${rest.map(s => `<span class="bf-sticker" ${open}>${stickerArtHtml(s)}</span>`).join('')}</div>` : '')
    + (onBox ? `<div class="bf-sticker bf-sticker-pt" ${open}>${stickerArtHtml(onBox)}</div>` : '');
}
/* [END: STICKER-ART] */
