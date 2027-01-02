/* [KEY: LIVE-BG]
   Live text on the card's own image: the printed words are erased, nothing else is touched.

   renderLivePatches (ui-battlefield.js) places blurred patches by the usual frame geometry, a first
   guess shown until the card's image has been read here. Then, for each box that gets new text
   (text box, type bar, power/toughness plate):
     1. the ground of the box is estimated without its ink (a rank filter: the 80th-percentile
        colour of a window wider than a stroke);
     2. every pixel clearly darker than that ground is ink, and so are the few around it
        (anti-aliasing and JPEG ringing);
     3. each ink pixel is refilled from the pixels around it that are not ink.
   The patch is transparent elsewhere, so every non-ink pixel is still the card's own: no edge to see.
   The text box's sides are found from its border line (an edge running straight along the whole
   side), and the patch stays a few pixels inside it.
   Any part that cannot be read keeps the blurred first guess. Display only.
   ========================================================================= */

const _liveBg = new Map();      // key -> { done, result }
const _liveBgQueue = [];
let _liveBgBusy = false;

function _lbLum(d, i) { return (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8; }

/* The median of n values counted in a 256-bin histogram (0 when it is never reached). */
function _lbMedian(hist, n) {
  let acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= n / 2) return i; }
  return 0;
}

/* [x0, y0, x1, y1] in pixels of a box given as fractions of the image. */
function _lbBox(f, W, H) {
  return [Math.round(f[0] * W), Math.round(f[1] * H), Math.round(f[2] * W), Math.round(f[3] * H)];
}

/* The middle 60% of a text box as pixel spans: [x0, x1, y0, y1] (borders are averaged along them). */
function _lbMid(t, W, H) {
  const px = (f, dim) => Math.round(f * dim);
  return [px(t[0] + (t[2] - t[0]) * 0.2, W), px(t[0] + (t[2] - t[0]) * 0.8, W), px(t[1] + (t[3] - t[1]) * 0.2, H), px(t[1] + (t[3] - t[1]) * 0.8, H)];
}

/* Rank filter of the rectangle [x0,x1) x [y0,y1): per pixel and channel, the value at quantile q
   of a (2r+1) by (2ry+1) window that reads the whole image (Huang's sliding histogram). */
function _lbRank(d, W, H, x0, y0, x1, y1, r, ry, q) {
  const w = x1 - x0, h = y1 - y0;
  const out = new Uint8ClampedArray(w * h * 4);
  const hist = new Int32Array(768);
  const med = [0, 0, 0], lt = [0, 0, 0];
  for (let y = y0; y < y1; y++) {
    hist.fill(0);
    med[0] = med[1] = med[2] = 0; lt[0] = lt[1] = lt[2] = 0;
    let n = 0;
    const ya = Math.max(0, y - ry), yb = Math.min(H - 1, y + ry);
    const col = (x, sign) => {
      if (x < 0 || x >= W) return;
      for (let yy = ya; yy <= yb; yy++) {
        const i = (yy * W + x) * 4;
        for (let c = 0; c < 3; c++) {
          const v = d[i + c];
          hist[c * 256 + v] += sign;
          if (v < med[c]) lt[c] += sign;
        }
        n += sign;
      }
    };
    for (let x = x0 - r; x <= x0 + r; x++) col(x, 1);
    for (let x = x0; x < x1; x++) {
      if (x > x0) { col(x - r - 1, -1); col(x + r, 1); }
      const th = Math.min(n - 1, Math.floor(n * q)), o = ((y - y0) * w + (x - x0)) * 4;
      for (let c = 0; c < 3; c++) {
        const hc = c * 256;
        let m = med[c], l = lt[c];
        while (l > th) { m--; l -= hist[hc + m]; }
        while (l + hist[hc + m] <= th) { l += hist[hc + m]; m++; }
        med[c] = m; lt[c] = l; out[o + c] = m;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

/* Erase the ink in the rectangle [x0,x1) x [y0,y1) of the image. Returns a PNG data URL of that
   rectangle, transparent except where ink was, which holds the ground refilled from the non-ink
   pixels around it.
   r, ry: half-size of the window the ground is estimated over; grow: how far the ink mask is
   widened; keep: an [x, y] corner from which nothing is erased (the P/T box in the text box's
   corner); sidesOnly: frame is looked for along the left and right edges only (true), or along
   the sides named ('rb'), or as on a type bar ('bar', see _lbErasePixels); light: the print is
   white on a dark ground (a Room's type bar), so the image is read as its negative, or 'both':
   white print with a dark shadow. rules: the rectangle is a text box, whose flavour-text bar (a faint
   line across it) is print too. */
function _lbErase(d, W, H, x0, y0, x1, y1, r, ry, grow, keep, sidesOnly, light, rules) {
  const w = x1 - x0, h = y1 - y0;
  if (w < 4 || h < 4) return null;
  let im;
  if (light === 'both') {
    // White print with a dark shadow (the 1997 frame's type line): the white goes first, then the shadow
    im = _lbErasePixels(d, W, H, x0, y0, x1, y1, r, ry, grow, keep, sidesOnly, true, undefined, rules);
    const d2 = new Uint8ClampedArray(d);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, i = ((y0 + y) * W + x0 + x) * 4;
      if (im.data[o + 3]) { d2[i] = im.data[o]; d2[i + 1] = im.data[o + 1]; d2[i + 2] = im.data[o + 2]; }
    }
    const under = _lbErasePixels(d2, W, H, x0, y0, x1, y1, r, ry, grow, keep, sidesOnly, false, 26, rules);
    for (let o = 0; o < im.data.length; o += 4) {
      if (under.data[o + 3]) { im.data[o] = under.data[o]; im.data[o + 1] = under.data[o + 1]; im.data[o + 2] = under.data[o + 2]; im.data[o + 3] = 255; }
    }
  } else im = _lbErasePixels(d, W, H, x0, y0, x1, y1, r, ry, grow, keep, sidesOnly, light, undefined, rules);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  cv.getContext('2d').putImageData(im, 0, 0);
  return _lbPatch(cv, im);
}

/* The pixels of _lbErase: an ImageData of the rectangle, opaque where ink was.
   clear: how much darker than the ground a pixel must be to count as print. */
function _lbErasePixels(d, W, H, x0, y0, x1, y1, r, ry, grow, keep, sidesOnly, light, clear, rules) {
  const w = x1 - x0, h = y1 - y0;
  const adapt = !light && !clear;
  const overArt = light === 'adapt';     // white print on a see-through box: the art shows under it
  clear = clear || 40;
  if (light) {
    const neg = new Uint8ClampedArray(d.length);
    for (let i = 0; i < d.length; i++) neg[i] = 255 - d[i];
    d = neg;
  }
  const ground = _lbRank(d, W, H, x0, y0, x1, y1, r, ry, 0.8);
  const kept = (x, y) => keep && x0 + x >= keep[0] && y0 + y >= keep[1];
  // Darker than the ground: clearly (ink, or the frame) or only a little (soft edge, shadow, grain)
  const dark = new Uint8Array(w * h);            // 1 = a little darker, 2 = clearly darker
  const gaps = new Int16Array(w * h), hist = new Int32Array(256);
  let counted = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (kept(x, y)) continue;
    const gap = Math.max(0, _lbLum(ground, (y * w + x) * 4) - _lbLum(d, ((y0 + y) * W + x0 + x) * 4));
    gaps[y * w + x] = gap; hist[gap]++; counted++;
  }
  // A mottled box (the parchment of the 1993 frames) is darker than its ground in half its pixels:
  // the median gap is its grain, as print covers far less than half a box. There print has to be darker.
  let faint = 14;
  if (overArt) {
    // The art under a see-through box is lighter than its ground too, in shapes that reach the box's
    // sides, but the print is far lighter still: it sets what counts as print (the top 2% of the box).
    let hi = 255;
    for (let n = 0; hi > 0 && n + hist[hi] <= counted * 0.02; hi--) n += hist[hi];
    clear = Math.max(clear, Math.round(hi * 0.5)); faint = Math.max(faint, Math.round(hi * 0.25));
  }
  if (adapt) {
    let grain = 0;
    for (let n = 0; grain < 255 && n + hist[grain] <= counted / 2; grain++) n += hist[grain];
    const extra = Math.min(8, Math.max(0, grain - 9));
    faint += 2 * extra; clear += 4 * extra;
  }
  for (let k = 0; k < gaps.length; k++) if (gaps[k] > faint) dark[k] = gaps[k] > clear ? 2 : 1;
  // ('white': a Room's type bar is marbled, light patches beside dark ones, and a light one the words run over was followed as frame, words and
  // all: Walk-In Closet kept its "— Room". The words are far whiter than any marble.)
  if (light === 'white') for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (_lbLum(d, ((y0 + y) * W + x0 + x) * 4) > 85) dark[y * w + x] = 0;
  }
  // ('seam': a mutate card's box is darker down to the foot of its mutate line. The line where the shades meet runs from side to
  // side, so it was taken for frame with every letter that touches it: it is print, and nothing is followed along it.)
  const seam = new Uint8Array(h);
  if (rules === 'seam') for (let y = 4; y < h - 4; y++) {
    let n = 0;
    for (let x = 0; x < w; x++) if (dark[y * w + x]) n++;
    if (n > w * 0.9) seam[y] = 1;
  }
  const near = (k, fn) => {
    const x = k % w, y = (k - x) / w;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if ((dx || dy) && xx >= 0 && xx < w && yy >= 0 && yy < h) fn(yy * w + xx);
    }
  };
  // Printed words are islands inside their box. Clearly dark pixels joined to the patch's own edge (or
  // the kept corner) are the frame coming in (a border line, the plate's rim, the holofoil stamp): they
  // stay, and so does everything within a few pixels of them (their soft edge and shadow).
  const frame = new Uint8Array(w * h);           // 1 = frame, 2 = beside it
  let front = [];
  const seed = (x, y) => { const k = y * w + x; if (dark[k] === 2 && !frame[k] && !seam[y]) { frame[k] = 1; front.push(k); } };
  // (The P/T digits stand as tall as the flat of their plate, so there only what comes in from the
  // left or right is frame.)
  // ('bar': a type bar. A letter's tail (p, g, y) can reach the patch's last row, and a first letter or
  // the shadow of the bar's end its first column; each was taken for frame with every letter joined to
  // it ("Shapeshifter" kept its "ap", an 8th Edition "Enchantment" its "En"). There only the set
  // symbol's side, the right, is followed as usual. Along the other three sides only a long run of
  // dark is frame, a border line, and nothing is followed out of the two rows or columns at those
  // sides into the patch, so a line there keeps no letter that touches it.)
  // (A side named in capitals is such a side, 'bar' is 'rTBL'. A prepare card's page ends its lines
  // at the book's spine: 'R'. 'v': the right side, where only a dark shape touching the patch's last
  // column that is 20 pixels tall or more (taller than a line of print) is frame, then followed as
  // usual: a text box's right line was found and the patch starts inside it, so a letter's tail
  // touching that column is print, while the P/T box of a Spacecraft's station line, which stands
  // across that side, is frame.)
  const from = sidesOnly === true ? 'lr' : sidesOnly === 'bar' ? 'rTBL' : (sidesOnly || 'lrtb');
  const strict = /[TBLR]/.test(from);
  const inEdge = (k) => {
    const x = k % w, y = (k - x) / w;
    return (y < 2 && from.includes('T')) || (y >= h - 2 && from.includes('B')) || (x < 2 && from.includes('L')) || (x >= w - 2 && from.includes('R'));
  };
  for (let x = 0; x < w; x++) { if (from.includes('t')) seed(x, 0); if (from.includes('b')) seed(x, h - 1); }
  for (let y = 0; y < h; y++) { if (from.includes('l')) seed(0, y); if (from.includes('r')) seed(w - 1, y); }
  if (from.includes('v')) {
    // (Each dark shape touching the last column, as far as it is joined: taller than a line of print, it is frame.)
    const seen = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const k0 = y * w + w - 1;
      if (dark[k0] !== 2 || seen[k0]) continue;
      const part = [k0], stack = [k0];
      let top = y, low = y;
      seen[k0] = 1;
      while (stack.length) {
        const k = stack.pop(), ky = (k - (k % w)) / w;
        if (ky < top) top = ky;
        if (ky > low) low = ky;
        near(k, (j) => { if (dark[j] === 2 && !seen[j]) { seen[j] = 1; part.push(j); stack.push(j); } });
      }
      if (low - top + 1 >= 20) for (const k of part) if (k % w === w - 1) seed(w - 1, (k - (w - 1)) / w);
    }
  }
  if (keep) {
    const kx = keep[0] - x0, ky = keep[1] - y0;
    // (Only what goes on into the corner: the last word of a line ending right above the P/T box touches
    // it too, and is print. dx, dy: the way into the corner; a glyph's soft underside is a pixel deep.)
    const darkAt = (x, y, k) => x < w && y < h && _lbLum(ground, k * 4) - _lbLum(d, ((y0 + y) * W + x0 + x) * 4) > clear;
    const goesOn = (x, y, k, dx, dy) => darkAt(x, y, k) && darkAt(x + 2 * dx, y + 2 * dy, k);
    if (kx > 0 && kx < w) for (let y = Math.max(0, ky); y < h; y++) if (goesOn(kx, y, y * w + kx - 1, 1, 0)) seed(kx - 1, y);
    if (ky > 0 && ky < h) for (let x = Math.max(0, kx); x < w; x++) if (goesOn(x, ky, (ky - 1) * w + x, 0, 1)) seed(x, ky - 1);
    if (kx > 0 && kx < w && ky > 0 && ky < h && goesOn(kx, ky, (ky - 1) * w + kx - 1, 1, 1)) seed(kx - 1, ky - 1);
  }
  const all = [];
  while (front.length) {
    const k = front.pop();
    all.push(k);
    near(k, (j) => { if (dark[j] === 2 && !frame[j] && !seam[(j - (j % w)) / w] && !(strict && inEdge(k) && !inEdge(j))) { frame[j] = 1; front.push(j); } });
  }
  if (strict) {
    // (along: the run's length in pixels along a side; at: the pixel n along it)
    const runs = (n, least, at) => {
      for (let i = 0, start = -1; i <= n; i++) {
        const on = i < n && dark[at(i)] === 2;
        if (on && start < 0) start = i;
        if (!on && start >= 0) {
          if (i - start >= least) for (let q = start; q < i; q++) { const k = at(q); if (!frame[k]) { frame[k] = 1; front.push(k); } }
          start = -1;
        }
      }
    };
    const least = Math.max(8, Math.round(0.035 * W));
    if (from.includes('T')) runs(w, least, (i) => i);
    if (from.includes('B')) runs(w, least, (i) => (h - 1) * w + i);
    if (from.includes('L')) runs(h, Math.round(h * 0.6), (i) => i * w);
    if (from.includes('R')) runs(h, Math.round(h * 0.6), (i) => i * w + w - 1);
    while (front.length) {
      const k = front.pop();
      all.push(k);
      near(k, (j) => { if (dark[j] === 2 && !frame[j] && inEdge(j)) { frame[j] = 1; front.push(j); } });
    }
  }
  front = all;
  for (let pass = 0; pass < 4 && front.length; pass++) {
    const next = [];
    for (const k of front) near(k, (j) => { if (!frame[j]) { frame[j] = 2; next.push(j); } });
    front = next;
  }
  // Ink: the clearly dark pixels that are not frame, and the slightly dark ones hanging on to them
  // (a glyph's soft edge, a symbol's disc), followed a few pixels only so the box's grain is left alone.
  let mask = new Uint8Array(w * h);
  front = [];
  for (let k = 0; k < dark.length; k++) if (dark[k] === 2 && !frame[k]) { mask[k] = 1; front.push(k); }
  for (let pass = 0; pass < 4 && front.length; pass++) {
    const next = [];
    for (const k of front) near(k, (j) => { if (dark[j] && !frame[j] && !mask[j]) { mask[j] = 1; next.push(j); } });
    front = next;
  }
  // A text box's flavour-text bar is a faint line across it, no part of the frame and too faint to count as
  // ink: a long run of slightly dark pixels in one row, clear of the box's top and foot, is print with its
  // neighbour rows. (Watery Grave eoe kept it as two lines.)
  if (rules && !overArt) {      // (not over art seen through the box: its streaks are no bar)
    const least = Math.max(Math.round(w * 0.2), 24);
    for (let y = 4; y < h - 4; y++) {
      for (let x = 0, start = -1, gap = 0; x <= w; x++) {
        const k = y * w + x, on = x < w && dark[k] && !frame[k] && !kept(x, y);
        if (on) { if (start < 0) start = x; gap = 0; continue; }
        if (start >= 0 && x < w && ++gap <= 2) continue;          // (a pixel or two of grain breaks no line)
        const end = x - gap;
        if (start >= 0 && end - start >= least) {
          for (let xx = start; xx < end; xx++) for (let dy = -1; dy <= 1; dy++) {
            const j = (y + dy) * w + xx;
            if (!frame[j] && !kept(xx, y + dy)) mask[j] = 1;
          }
        }
        start = -1; gap = 0;
      }
    }
  }
  // Widen the mask: a glyph's soft edge and the ringing around it are ink too
  for (let pass = 0; pass < grow; pass++) {
    const next = new Uint8Array(mask);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (mask[y * w + x] || frame[y * w + x] || kept(x, y)) continue;
      if ((x > 0 && mask[y * w + x - 1]) || (x < w - 1 && mask[y * w + x + 1])
        || (y > 0 && mask[(y - 1) * w + x]) || (y < h - 1 && mask[(y + 1) * w + x])) next[y * w + x] = 1;
    }
    mask = next;
  }
  // Summed-area tables of the non-ink pixels: their colour and their count
  const sw = w + 1, sat = [0, 1, 2, 3].map(() => new Float64Array(sw * (h + 1)));
  for (let y = 0; y < h; y++) {
    const row = [0, 0, 0, 0];
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x] && !kept(x, y)) {
        const i = ((y0 + y) * W + x0 + x) * 4;
        row[0] += d[i]; row[1] += d[i + 1]; row[2] += d[i + 2]; row[3] += 1;
      }
      const o = (y + 1) * sw + x + 1;
      for (let c = 0; c < 4; c++) sat[c][o] = sat[c][o - sw] + row[c];
    }
  }
  const box = (c, xa, ya, xb, yb) => sat[c][yb * sw + xb] - sat[c][ya * sw + xb] - sat[c][yb * sw + xa] + sat[c][ya * sw + xa];
  // The mean of the non-ink pixels within R of (x, y), or null when there are too few
  const meanAt = (x, y, R, least, out) => {
    const xa = Math.max(0, x - R), ya = Math.max(0, y - R), xb = Math.min(w, x + R + 1), yb = Math.min(h, y + R + 1);
    const n = box(3, xa, ya, xb, yb);
    if (n < least) return false;
    for (let c = 0; c < 3; c++) out[c] = box(c, xa, ya, xb, yb) / n;
    return true;
  };
  // First guess for each ink pixel: the mean of the non-ink pixels around it
  const val = new Float32Array(w * h * 3), list = [], m3 = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (mask[k]) {
        list.push(k);
        if (!(meanAt(x, y, 3, 8, m3) || meanAt(x, y, 6, 8, m3) || meanAt(x, y, 12, 8, m3))) for (let c = 0; c < 3; c++) m3[c] = ground[k * 4 + c];
      } else if (kept(x, y) || !meanAt(x, y, 1, 1, m3)) continue;
      // (A non-ink pixel stands for itself and its neighbours: one speck does not streak.)
      for (let c = 0; c < 3; c++) val[k * 3 + c] = m3[c];
    }
  }
  // Then the ground is carried across each gap from all its sides (each ink pixel settles at the mean
  // of its four neighbours), so a gap in a mottled box shades across and is no flat square.
  const usable = (x, y) => x >= 0 && x < w && y >= 0 && y < h && (mask[y * w + x] || !kept(x, y));
  let n, a, b, c;
  const take = (x, y, j) => { if (usable(x, y)) { j *= 3; a += val[j]; b += val[j + 1]; c += val[j + 2]; n++; } };
  for (let pass = 0; pass < 60; pass++) {
    for (let q = 0; q < list.length; q++) {
      const k = list[pass & 1 ? list.length - 1 - q : q], x = k % w, y = (k - x) / w;
      n = a = b = c = 0;
      take(x - 1, y, k - 1); take(x + 1, y, k + 1); take(x, y - 1, k - w); take(x, y + 1, k + w);
      if (n) { val[k * 3] = a / n; val[k * 3 + 1] = b / n; val[k * 3 + 2] = c / n; }
    }
  }
  // And the box's grain is put back: what a non-ink pixel nearby differs by from those around it
  // (never more than faint print would).
  const im = new ImageData(w, h);
  for (const k of list) {
    const x = k % w, y = (k - x) / w, o = k * 4;
    let g0 = 0, g1 = 0, g2 = 0;
    for (let t = 0; t < 8; t++) {
      const hash = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(t + 1, 83492791)) >>> 0;
      const sx = x + (hash % 41) - 20, sy = y + ((hash >>> 8) % 41) - 20;
      if (sx < 0 || sx >= w || sy < 0 || sy >= h || mask[sy * w + sx] || frame[sy * w + sx] || kept(sx, sy)) continue;
      if (!meanAt(sx, sy, 2, 6, m3)) continue;
      const i = ((y0 + sy) * W + x0 + sx) * 4, lim = faint;
      g0 = Math.max(-lim, Math.min(lim, d[i] - m3[0])); g1 = Math.max(-lim, Math.min(lim, d[i + 1] - m3[1])); g2 = Math.max(-lim, Math.min(lim, d[i + 2] - m3[2]));
      break;
    }
    const v = [val[k * 3] + g0, val[k * 3 + 1] + g1, val[k * 3 + 2] + g2];
    for (let c = 0; c < 3; c++) im.data[o + c] = light ? 255 - v[c] : v[c];
    im.data[o + 3] = 255;
  }
  return im;
}

/* A box's border line: the position within `range` pixels of `guess` where the image steps most
   strongly from dark to light going into the box, averaged along the whole side (text never lines up
   along a side, a border does). side: 'l' | 'r' | 't' | 'b'; a, b: the span along the side to average
   over. Returns the first pixel inside the box, or null when no line stands out. */
function _lbEdge(d, W, H, side, guess, range, a, b, any) {
  const horiz = side === 'l' || side === 'r';
  const inward = (side === 'l' || side === 't') ? 1 : -1;
  const lim = horiz ? W : H;
  let best = null, bestScore = 0;
  for (let p = Math.max(3, guess - range); p <= Math.min(lim - 4, guess + range); p++) {
    let sum = 0, n = 0;
    for (let q = a; q < b; q += 2) {
      const at = (k) => horiz ? _lbLum(d, (q * W + p + k * inward) * 4) : _lbLum(d, ((p + k * inward) * W + q) * 4);
      sum += (at(0) + at(1) + at(2)) - (at(-1) + at(-2) + at(-3));
      n++;
    }
    // (any: a step either way, for a dark box inside a pale line)
    const score = any ? Math.abs(sum / (3 * n)) : sum / (3 * n);
    if (score > bestScore) { bestScore = score; best = p; }
  }
  return bestScore >= 5 ? best : null;
}

/* Where each frame prints its boxes, as fractions of the image (measured on Scryfall's images):
   text = the text box, plate = the flat inside of the P/T box, cut = the corner of the text box the
   P/T box covers, type = the part of the type bar that holds the words (it stops before the set
   symbol), name = the title bar up to its right end (the mana cost is found in it). levels = the P/T
   boxes of a leveler's three bands (all 26 cards measured alike). The 1993 and 1997
   frames ('old') print the type line and P/T in white straight on the frame, in the same places. */
const LB_FRAME = {
  '2015': { text: [0.076, 0.631, 0.924, 0.922], plate: [0.791, 0.903, 0.930, 0.937], cut: [0.766, 0.889], type: [0.072, 0.569, 0.862, 0.611], name: [0.074, 0.053, 0.940, 0.097],
            levels: [[0.816, 0.659, 0.904, 0.690], [0.816, 0.754, 0.904, 0.785], [0.816, 0.851, 0.904, 0.883]] },
  '2003': { text: [0.084, 0.628, 0.910, 0.899], plate: [0.752, 0.900, 0.908, 0.935], cut: [0.726, 0.886], type: [0.086, 0.571, 0.861, 0.609], name: [0.082, 0.057, 0.930, 0.101],
            levels: [[0.789, 0.657, 0.893, 0.690], [0.789, 0.747, 0.893, 0.779], [0.789, 0.836, 0.893, 0.868]] },      // (to row 413 of 680: a letter's tail ends there, the bar's line is at 415 or 416)
  // White words with a dark shadow, straight on the frame (light: 'both');
  // the type line stops before the set symbol, which may come in from the right.
  'old':  { text: [0.107, 0.600, 0.893, 0.884], plate: [0.803, 0.899, 0.934, 0.941], type: [0.082, 0.559, 0.877, 0.594], light: 'both', typeSeeds: 'r', name: [0.090, 0.046, 0.925, 0.087] },
  // The "future" frame (Future Sight and later printings in its style): the text box has bowed sides and
  // a rounded foot, and the P/T box sits under it, not in its corner. A coloured card prints its type
  // line and P/T in white on a dark bar and plate, a pale card in black: each is read off the image
  // (fixed: the places are used as measured, no border line is looked for).
  // (A full line of text ends 7 px from the box's side at mid height: the patch runs to the side there,
  // and where the side bows in it is frame.)
  // The bar's left end casts a soft shadow that reaches the first letter: only the set symbol, on the
  // right, is frame there.
  'future': { text: [0.090, 0.631, 0.918, 0.884], plate: [0.781, 0.896, 0.920, 0.946], type: [0.119, 0.568, 0.862, 0.616], fixed: true, typeSeeds: 'r' },
};

/* The type bar, found in the image: the pale band about a type line high, with a dark line above and
   below it across the card and words on it. Tokens, Sagas, Classes and tall planeswalkers print it at
   different heights. Returns [first row inside, last row inside] or null. bold: the band's evenness is
   judged by each row's ground, not its mean; from, to: where the bar's top is looked for, as fractions
   of the height. */
function _lbFindBar(d, W, H, bold, from, to) {
  const a = Math.round(W * 0.12), b = Math.round(W * 0.80);
  const row = new Float64Array(H);
  for (let y = 0; y < H; y++) {
    let sum = 0, n = 0;
    for (let x = a; x < b; x += 2) { sum += _lbLum(d, (y * W + x) * 4); n++; }
    row[y] = sum / n;
  }
  // A row's ground, even under print: its upper quartile. (A long bold type line, "Token Artifact
  // Creature — Construct", inks half of a row, so by the rows' means the band is not even: half of it
  // or the gap under it was taken for the bar. For the vanilla tokens Scryfall calls full-art.)
  const hiOf = new Map(), samples = new Uint8Array(Math.ceil((b - a) / 2));
  const hi = (y) => {
    if (hiOf.has(y)) return hiOf.get(y);
    let n = 0;
    for (let x = a; x < b; x += 2) samples[n++] = _lbLum(d, (y * W + x) * 4);
    const v = samples.subarray(0, n).slice().sort()[Math.floor(n * 0.75)];
    hiOf.set(y, v);
    return v;
  };
  const into = (y, dir) => (row[y] + row[y + dir] + row[y + 2 * dir]) / 3 - Math.min(row[y - dir], row[y - 2 * dir]);
  let best = null, bestScore = 0;
  for (let y1 = Math.round(H * (from || 0.45)); y1 < Math.round(H * (to || 0.90)); y1++) {
    const top = into(y1, 1);
    if (top < 25) continue;
    for (let hgt = Math.round(H * 0.034); hgt <= Math.round(H * 0.058); hgt++) {
      const y2 = y1 + hgt;
      if (y2 + 3 >= H) break;
      const score = Math.min(top, into(y2, -1));
      if (score <= bestScore) continue;
      // The band itself is pale and even, and it has words on it at the left
      let lo = 255;
      for (let y = y1 + 3; y <= y2 - 3; y++) lo = Math.min(lo, bold ? hi(y) : row[y]);
      const ground = Math.min(row[y1 + 1], row[y2 - 1]);
      if (lo < ground - 45) continue;
      let ink = 0;
      for (let y = y1 + 3; y <= y2 - 3; y++) {
        for (let x = Math.round(W * 0.08); x < Math.round(W * 0.5); x++) if (_lbLum(d, (y * W + x) * 4) < ground - 70) ink++;
      }
      if (ink < 40) continue;
      bestScore = score; best = [y1, y2];
    }
  }
  return best;
}

/* Frames whose type bar is found in the image. text: a Saga's (left) or a Class's (right) text column. */
const LB_BAR_FRAME = {
  'pw':    {},
  // under: a token's text box, when it prints one, sits under its type bar (left, gap below the bar,
  // right, bottom); bar: where the bar's words are.
  'token': { plate: [0.791, 0.903, 0.930, 0.937], cut: [0.766, 0.889], under: [0.076, 0.014, 0.924, 0.922] },
  'token03': { plate: [0.752, 0.900, 0.912, 0.944], under: [0.090, 0.018, 0.914, 0.888], bar: [0.085, 0.80] },
  'saga':  { text: [0.058, 0.112, 0.497, 0.836], tight: true },
  'class': { text: [0.498, 0.112, 0.925, 0.836], tight: true },
};

/* A planeswalker's type bar. A pale row of its text can stand out more (Ashiok, Wicked Manipulator, borderless): the bar goes on to the left over
   the strip where the loyalty shields are, a row of the text box does not. */
function _lbPwBar(d, W, H) {
  const upper = (bar, x0, x1, q) => {
    const at = [];
    for (let y = bar[0] + 4; y < bar[1] - 3; y++) for (let x = Math.round(x0 * W); x < x1 * W; x++) at.push(_lbLum(d, (y * W + x) * 4));
    return _lbMedian2(at, q);
  };
  for (const bold of [false, true]) {
    for (let to = .66, n = 0; n < 4 && to > .49; n++) {
      const bar = _lbFindBar(d, W, H, bold, .47, to);
      if (!bar) break;
      if (upper(bar, .065, .105, .55) > upper(bar, .3, .7, .75) * .82) {
        // (On a white frame that strip is pale beside the text too: a second such row right above this one, at one of the heights a bar has, is the bar. Niko Aris khm 289.)
        const above = _lbFindBar(d, W, H, bold, .47, bar[0] / H - .004);
        return above && above[1] < bar[0] && bar[0] - above[1] < .035 * H && [.495, .562].some(at => Math.abs(above[0] / H - at) < .011) && upper(above, .065, .105, .55) > upper(above, .3, .7, .75) * .82 ? above : bar;
      }
      to = bar[0] / H - .004;
    }
  }
  return null;
}

/* Its type bar's foot where that bar is dark, with white words (the back of a card that transforms, Ashiok woe 297): the box under it is pale over its
   whole width, from one row to the next. */
function _lbPwFoot(d, W, H) {
  const pale = (y) => {
    const at = [];
    for (let x = Math.round(.17 * W); x < .9 * W; x += 2) at.push(_lbLum(d, (y * W + x) * 4));
    return _lbMedian2(at, .3);
  };
  const rows = new Map(), row = (y) => { if (!rows.has(y)) rows.set(y, pale(y)); return rows.get(y); };
  let best = null, most = 55;
  for (let y = Math.round(.5 * H); y < .66 * H; y++) {
    const under = Math.min(row(y + 3), row(y + 4), row(y + 5)), jump = under - Math.max(row(y - 1), row(y - 2), row(y - 3));
    if (under > 110 && jump > most) { most = jump; best = y; }
  }
  return best === null ? null : best - Math.round(.008 * H);
}

/* A planeswalker's text box without its print: bar is the last row of the type bar. All its frames since 2009 are measured alike: the box from 12.35% to
   92.2% of the width, the loyalty shields over its left side from 4.3%, the starting loyalty from 77.5% on and below 88.2% of the height.
   The box is see-through, with a darker band behind every second ability: its ground is the pale part of each of 16 by 10 cells, the
   bands evened out, and ui-battlefield.js draws them anew behind its own rows. The frame beside it is filled in, where a shield was, from the rows
   above and below. Null if no shield is found or the box is dark. */
function _lbPwGround(d, W, H, bar) {
  const X0 = Math.round(.043 * W), XL = Math.round(.1235 * W), X1 = Math.round(.922 * W), y0 = bar + Math.round(.010 * H), y1 = Math.round(.902 * H);
  const yIn = Math.round(.882 * H), sx = Math.round(.16 * W), NX = 16, NY = 10;
  const cw = (X1 - sx) / NX, ch = (yIn - y0 - 2) / NY, cells = [], rowLum = [], whole = [];
  for (let j = 0; j < NY; j++) {
    let sum = 0;
    for (let i = 0; i < NX; i++) {
      const at = [];
      for (let y = Math.round(y0 + 2 + j * ch); y < y0 + 2 + (j + 1) * ch; y++) for (let x = Math.round(sx + i * cw); x < sx + (i + 1) * cw; x++) at.push((y * W + x) * 4);
      const lums = at.map(k => _lbLum(d, k)), from = _lbMedian2(lums, .6);
      const c = [0, 0, 0];
      let n = 0;
      for (const k of at) if (_lbLum(d, k) >= from) { c[0] += d[k]; c[1] += d[k + 1]; c[2] += d[k + 2]; n++; }
      cells.push(c.map(v => v / n));
      const lum = (c[0] * 77 + c[1] * 150 + c[2] * 29) / 256 / n;
      whole.push(_lbMedian2(lums, .5) / lum);
      sum += lum;
    }
    rowLum.push(sum / NX);
  }
  const pale = _lbMedian2(rowLum, .7);
  // (White words on a dark box, or straight on the art: not this frame.)
  if (pale < 130 || _lbMedian2(whole, .3) < .76) return null;
  cells.forEach((c, k) => { const by = Math.max(.9, Math.min(1.4, pale / rowLum[Math.floor(k / NX)])); cells[k] = c.map(v => Math.min(255, v * by)); });
  // The rows with a shield: solid black where only the box's own margin is otherwise.
  // (The box starts a little further right on the 2003 frame: a column dark nearly all the way down is its edge, and what is left of that the frame.)
  const shield = new Uint8Array(H), at = [], isDark = (x, y) => _lbLum(d, (y * W + x) * 4) < pale * .45;
  let cols = [];
  for (let x = Math.round(.120 * W); x < Math.round(.147 * W); x++) {
    let n = 0;
    for (let y = y0; y < yIn; y++) if (isDark(x, y)) n++;
    if (n < .8 * (yIn - y0)) cols.push(x); else cols = [];
  }
  if (cols.length < 3) return null;
  let dark = 0, most = 0;
  for (let y = y0; y < y1; y++) {
    dark = cols.filter(x => isDark(x, y)).length / cols.length > .36 ? dark + 1 : 0;
    most = Math.max(most, dark);
    if (dark) at.push(y);
  }
  // (Four shields or more stand close together: less is taken around each, so that rows of the frame alone are left between them.)
  for (const by of [.022, .014, .009]) {
    const pad = Math.round(by * H);
    shield.fill(0);
    for (const y of at) for (let k = y - pad; k <= y + pad; k++) if (k >= 0 && k < H) shield[k] = 1;
    if (shield.subarray(y0, yIn).filter(v => !v).length > .15 * (yIn - y0)) break;
  }
  if (most < .02 * H) return null;
  if (!shield.subarray(y0, yIn).includes(0)) return null;
  const above = new Int32Array(H).fill(-1), below = new Int32Array(H).fill(-1);
  for (let y = y0, last = -1; y < y1; y++) { if (!shield[y]) last = y; above[y] = last; }
  for (let y = y1 - 1, last = -1; y >= y0; y--) { if (!shield[y]) last = y; below[y] = last; }
  const w = X1 - X0, h = y1 - y0, cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d'), out = g.createImageData(w, h), o = out.data;
  for (let y = y0; y < y1; y++) {
    const v = Math.max(0, Math.min(NY - 1, (y - y0 - 2) / ch - .5)), j = Math.min(NY - 2, Math.floor(v)), fy = v - j;
    for (let x = X0; x < X1; x++) {
      const k = ((y - y0) * w + x - X0) * 4;
      if (x < XL) {
        const p = above[y] < 0 ? below[y] : above[y], q = below[y] < 0 ? p : below[y];
        if (!shield[y] || p < 0) continue;
        const f = q > p ? (y - p) / (q - p) : 0, m = (p * W + x) * 4, n = (q * W + x) * 4;
        for (let c = 0; c < 3; c++) o[k + c] = d[m + c] * (1 - f) + d[n + c] * f;
      } else {
        // (Not the box's rounded corner, nor the loyalty at its foot.)
        if ((x < .18 * W && y > .893 * H) || (x > .775 * W && y > yIn)) continue;
        const u = Math.max(0, Math.min(NX - 1, (x - sx) / cw - .5)), i = Math.min(NX - 2, Math.floor(u)), fx = u - i, at = j * NX + i;
        for (let c = 0; c < 3; c++) {
          o[k + c] = (cells[at][c] * (1 - fx) + cells[at + 1][c] * fx) * (1 - fy) + (cells[at + NX][c] * (1 - fx) + cells[at + NX + 1][c] * fx) * fy;
        }
      }
      o[k + 3] = 255;
    }
  }
  g.putImageData(out, 0, 0);
  return { ground: _lbRect(X0, y0, X1, y1, W, H, cv.toDataURL()), text: { x: X0 / W, y: y0 / H, w: w / W, h: (yIn - y0) / H, url: '' } };
}
// The value a share q of the numbers are below
function _lbMedian2(list, q) { return list.slice().sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))]; }

function _liveBgAnalyzeBar(d, W, H, frame, hasPt, hasText, found) {
  const fr = LB_BAR_FRAME[frame];
  const px = (f, dim) => Math.round(f * dim);
  const res = { aspect: H / W };
  const bar = found || (frame === 'pw' ? _lbPwBar(d, W, H) : _lbFindBar(d, W, H, !!fr.bold, fr.from, fr.to));
  if (bar) {
    res.barTop = bar[0] / H;
    const a = px((fr.bar || [0.075])[0], W), c = px((fr.bar || [0, 0.86])[1], W), b = bar[0] + 2, e = bar[1] - 1;
    res.type = _lbRect(a, b, c, e, W, H, _lbErase(d, W, H, a, b, c, e, px(0.05, W), 3, 2, null, true));
  }
  const foot = frame === 'pw' ? (bar ? bar[1] : _lbPwFoot(d, W, H)) : null;
  if (foot) Object.assign(res, _lbPwGround(d, W, H, foot));
  const range = px(0.022, W);
  const side = (s, guess, a, b) => {
    const edge = _lbEdge(d, W, H, s, guess, range, a, b);
    const inward = (s === 'l' || s === 't') ? 1 : -1;
    // A column's words start right at its edge; what is frame there is kept anyway
    return edge === null ? guess + inward * (fr.tight ? 3 : 8) : edge + inward * (fr.tight ? 1 : 4);
  };
  let t = fr.text;
  if (fr.under && bar && hasText && bar[1] < H * 0.80) t = [fr.under[0], bar[1] / H + fr.under[1], fr.under[2], fr.under[3]];
  if (t) {
    const [mx0, mx1, my0, my1] = _lbMid(t, W, H);
    const x0 = side('l', px(t[0], W), my0, my1), x1 = side('r', px(t[2], W), my0, my1) + 1;
    const y0 = side('t', px(t[1], H), mx0, mx1), y1 = side('b', px(t[3], H), mx0, px(t[0] + (t[2] - t[0]) * 0.42, W)) + 1;
    const keep = (hasPt && fr.cut) ? [px(fr.cut[0], W), px(fr.cut[1], H)] : null;
    // A Case's "To solve" and "Solved" start right at the column's left line:
    // where that line was found, what is dark along it is print. (A Class's
    // level bars reach the right side too; a Saga's badges come in from the left.)
    const leftIsPrint = frame === 'class' && _lbEdge(d, W, H, 'l', px(t[0], W), range, my0, my1) !== null;
    res.text = _lbRect(x0, y0, x1, y1, W, H, _lbErase(d, W, H, x0, y0, x1, y1, px(0.02, W), px(0.02, W), 3, keep, leftIsPrint ? 'rtb' : false));
  }
  if (fr.plate && hasPt) {
    const [a, b, c, e] = _lbBox(fr.plate, W, H);
    res.pt = _lbRect(a, b, c, e, W, H, _lbErase(d, W, H, a, b, c, e, px(0.03, W), 2, 2, null, true));
  }
  return res;
}

/* Frames read from measured places. Cards printed on their side are read turned upright (fractions
   of the turned image, 680 by 488); upright: the card is printed upright. type: the words of the type
   bar; light: they are white on a dark bar (true), or white with a dark shadow ('both'); typeSeeds:
   the sides of that patch frame may come in from; texts: the text boxes, a Room's two doors left to
   right; plate: the printed power and toughness; range: how far a text box's side is looked for from
   its place; half: the image is read turned around. */
const LB_SIDE_FRAME = {
  // Every Room prints "Enchantment — Room": only that stretch of the (marbled) bar is cleaned
  'room': { type: [0.094, 0.549, 0.36, 0.590], light: 'white', typeSeeds: 'none', texts: [[0.097, 0.705, 0.484, 0.949], [0.556, 0.705, 0.941, 0.949]] },
  // cut: the corner of the text box that holds the back face's power and toughness and the defense shield.
  'battle': { type: [0.118, 0.586, 0.86, 0.648], texts: [[0.122, 0.672, 0.929, 0.955]], cut: [0.865, 0.80] },
  // The promo tokens of 2001 to 2003 (mpr, pr2, p03): the lower part of the 1997 card frame. Type line
  // and power/toughness are white with a shadow, straight on the coloured panel; the small text box differs by colour.
  'token97': { upright: true, type: [0.148, 0.666, 0.79, 0.699], light: 'both', typeSeeds: 'r', texts: [[0.160, 0.706, 0.830, 0.862]], plate: [0.762, 0.878, 0.881, 0.922], range: 0.025 },
  // A flip card on the 2003 frame (Kamigawa): each half has a low text box, and under it a type bar that
  // ends in the power/toughness box. A flipped card ('...b') is read turned around (half: true), as the
  // battlefield shows it: its half sits 19 px lower, under the artist's line. A text box's foot is the
  // top line of the type bar, and the name bar's lines are a few pixels above its top: the box is used
  // as measured (fixed: its inside, no border line is looked for; a long dark run along a side is
  // frame, a letter that touches a side is print).
  'flip03':  { upright: true, fixed: true, type: [0.074, 0.253, 0.795, 0.299], typeSeeds: 'bar', texts: [[0.074, 0.1265, 0.910, 0.2426]], plate: [0.807, 0.257, 0.918, 0.301] },
  'flip03b': { upright: true, fixed: true, half: true, type: [0.078, 0.281, 0.795, 0.325], typeSeeds: 'bar', texts: [[0.088, 0.150, 0.924, 0.2647]], plate: [0.807, 0.287, 0.918, 0.329] },
  // The same on the 2015 frame (Nezumi Graverobber cm2, Budoka Gardener c18): the first half's type bar
  // holds the set symbol before the P/T box.
  'flip15':  { upright: true, fixed: true, type: [0.078, 0.2353, 0.738, 0.2838], typeSeeds: 'bar', texts: [[0.076, 0.0956, 0.926, 0.225]], plate: [0.822, 0.2426, 0.926, 0.2838] },
  'flip15b': { upright: true, fixed: true, half: true, type: [0.078, 0.3132, 0.803, 0.3618], typeSeeds: 'bar', texts: [[0.074, 0.1735, 0.926, 0.3029]], plate: [0.822, 0.3206, 0.926, 0.3618] },
};

function _liveBgAnalyzeSide(d, W, H, frame, hasPt) {
  const fr = LB_SIDE_FRAME[frame];
  const px = (f, dim) => Math.round(f * dim);
  const res = { aspect: H / W, texts: [] };
  if (fr.type) {
    const [a, b, c, e] = _lbBox(fr.type, W, H);
    res.type = _lbRect(a, b, c, e, W, H, _lbErase(d, W, H, a, b, c, e, px(0.04, W), 3, 2, null, fr.typeSeeds || false, fr.light));
  }
  if (fr.plate && hasPt) {
    const [a, b, c, e] = _lbBox(fr.plate, W, H);
    res.pt = _lbRect(a, b, c, e, W, H, _lbErase(d, W, H, a, b, c, e, px(0.03, W), 3, 2, null, 'none', fr.light));
  }
  const range = px(fr.range || 0.016, W);
  for (const t of fr.texts || []) {
    const [mx0, mx1, my0, my1] = _lbMid(t, W, H);
    // Each side from its border line; where none stands out, well inside the measured place, and what
    // is dark along that side is taken for frame.
    let seeds = '';
    const side = (s, guess, a, b) => {
      const edge = _lbEdge(d, W, H, s, guess, range, a, b);
      const inward = (s === 'l' || s === 't') ? 1 : -1;
      if (edge === null) { seeds += s; return guess + inward * 6; }
      return edge + inward * 2;
    };
    const x0 = fr.fixed ? px(t[0], W) : side('l', px(t[0], W), my0, my1), x1 = fr.fixed ? px(t[2], W) : side('r', px(t[2], W), my0, my1) + 1;
    const y0 = fr.fixed ? px(t[1], H) : side('t', px(t[1], H), mx0, mx1), y1 = fr.fixed ? px(t[3], H) : side('b', px(t[3], H), mx0, mx1) + 1;
    if (fr.fixed) seeds = 'LRTB';
    const keep = fr.cut ? [px(fr.cut[0], W), px(fr.cut[1], H)] : null;
    res.texts.push(_lbRect(x0, y0, x1, y1, W, H, _lbErase(d, W, H, x0, y0, x1, y1, px(0.015, W), px(0.015, W), 3, keep, seeds || 'none')));
  }
  return res;
}

/* The title bar: where the name ends and the mana cost begins. The cost's right edge is the rightmost
   column with print (a frame line, print in nearly every row, is not); its symbols are each about
   2.65% of the card wide, so all but part of the first are passed over, and the cost starts after the
   first gap of 1.2% of the card. cost: how many mana symbols it prints. Returns the patch's right
   end, or null. */
function _lbNameEnd(d, W, H, x0, y0, x1, y1, cost) {
  if (!cost) return x1;
  const h = y1 - y0, hist = new Uint32Array(256);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) hist[_lbLum(d, (y * W + x) * 4)]++;
  const med = _lbMedian(hist, (y1 - y0) * (x1 - x0));
  const ink = (x) => { let c = 0; for (let y = y0; y < y1; y++) if (Math.abs(_lbLum(d, (y * W + x) * 4) - med) > 55) c++; return c; };
  let x = x1 - 1;
  while (x > x0 && (ink(x) === 0 || ink(x) > h * 0.85)) x--;
  x -= Math.round(cost * 0.0265 * W * 0.8);
  const gap = Math.max(4, Math.round(0.012 * W));
  let run = 0;
  for (; x > x0; x--) {
    if (ink(x) === 0) { if (++run >= gap) break; } else run = 0;
  }
  return x > x0 ? x + run - 2 : null;
}

function _lbRect(x0, y0, x1, y1, W, H, url) {
  return url ? { x: x0 / W, y: y0 / H, w: (x1 - x0) / W, h: (y1 - y0) / H, url } : null;
}

/* A showcase or borderless printing ('show'): is a region of the image a box with print on it? Returns
   { plain: the share of its pixels near its median brightness, light: the print is lighter than the ground }. */
function _lbRegion(d, W, H, f) {
  const [x0, y0, x1, y1] = _lbBox(f, W, H);
  const hist = new Uint32Array(256);
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { hist[_lbLum(d, (y * W + x) * 4)]++; n++; }
  const med = _lbMedian(hist, n);
  let near = 0, above = 0, below = 0;
  for (let i = 0; i < 256; i++) {
    if (Math.abs(i - med) <= 22) near += hist[i];
    else if (i > med + 50) above += hist[i];
    else if (i < med - 50) below += hist[i];
  }
  // Over dark art (black hair under a see-through box) more pixels are far below the median than the
  // thin white print is above it. Print is thin: pixels 40 lighter than both pixels four to their left
  // and right, against pixels 40 darker than both, say which it is when they say it clearly.
  let thinLight = 0, thinDark = 0;
  for (let y = y0; y < y1; y++) for (let x = x0 + 4; x < x1 - 4; x++) {
    const l = _lbLum(d, (y * W + x) * 4), a = _lbLum(d, (y * W + x - 4) * 4), c = _lbLum(d, (y * W + x + 4) * 4);
    if (l - Math.max(a, c) > 40) thinLight++; else if (Math.min(a, c) - l > 40) thinDark++;
  }
  let light = above > below;
  if (thinLight + thinDark >= 40) {
    if (thinLight >= thinDark * 1.25) light = true; else if (thinDark >= thinLight * 1.25) light = false;
  }
  return { plain: near / n, light, med, thin: thinLight + thinDark };
}

/* A showcase or borderless printing ('show'): how many pixels lower (or, if negative, higher) than
   the usual place its type line is printed. The rows of the words' small letters hold print in a
   quarter to three quarters of their pixels (a frame line holds it in nearly all), 9 to 16 rows of 680
   together; on the usual frame their middle is 55% down the measured place. Returns null when no such
   rows are found: no type line is printed there. (near: an extended-art printing, whose dark bar is in the usual place or, over a short
   text box, 4% lower: looked for in the first alone, as rows of the art above it could be taken for words.) */
function _lbTypeShift(d, W, H, f, light, near) {
  const x0 = Math.round(f[0] * W) + 4, x1 = Math.round((f[0] + (f[2] - f[0]) * 0.6) * W);
  // (As much as 5% of the card higher: the dragon frames of 2025 have a band of ornament above the text box.)
  const yA = Math.round((f[1] - 0.06) * H), yB = Math.round((f[3] + 0.025) * H);
  const hist = new Uint32Array(256);
  let n = 0;
  for (let y = Math.round(f[1] * H); y < Math.round(f[3] * H); y++) for (let x = x0; x < x1; x++) { hist[_lbLum(d, (y * W + x) * 4)]++; n++; }
  const med = _lbMedian(hist, n);
  const usual = (f[1] + (f[3] - f[1]) * 0.55) * H;
  const share = [];
  for (let y = yA; y < yB; y++) {
    let c = 0;
    for (let x = x0; x < x1; x++) { const l = _lbLum(d, (y * W + x) * 4); if (light ? l > med + 50 : l < med - 50) c++; }
    share.push(c / (x1 - x0));
  }
  // (A short line, "Creature" alone, fills far less of a row than a long one.)
  for (const least of [0.25, 0.12, 0.06]) {
    let best = null, start = -1;
    for (let i = 0; i <= share.length; i++) {
      const words = i < share.length && share[i] >= least && share[i] <= 0.75;
      if (words && start < 0) start = i;
      if (!words && start >= 0) {
        const len = i - start, mid = yA + (start + i - 1) / 2;
        if (len >= 0.013 * H && len <= 0.024 * H && (!near || Math.abs(mid - usual) <= 0.012 * H) && (best === null || Math.abs(mid - usual) < Math.abs(best - usual))) best = mid;
        start = -1;
      }
    }
    if (best !== null) {
      const dy = Math.round(best - usual);
      return Math.abs(dy) >= 3 ? dy : 0;
    }
  }
  return null;
}

function _liveBgRead(img, frame, hasPt, hasText, ind, page, cost, line) {
  const show = frame === 'show';
  let fr = LB_FRAME[show ? '2015' : frame];
  // An Adventure, Omen or prepare card: the text box is an open book and the card's own rules are on one
  // page (page 'r': right, from the spine at 50.2% of the width; 'l': left, up to 49.2%); the spell's
  // page stays as printed. A prepare card's P/T box is in the spell's page.
  if (fr && page === 'r') fr = { ...fr, text: [0.502, fr.text[1], fr.text[2], 0.917] };
  if (fr && page === 'l') fr = { ...fr, text: [fr.text[0], fr.text[1], 0.492, fr.text[3]], cut: null };
  // A leveler (page 'v0' to 'v2'): its P/T box is the one of the band it is in.
  if (fr?.levels && /^v\d$/.test(page)) fr = { ...fr, plate: fr.levels[+page[1]] || fr.levels[0], cut: null };
  const measured = LB_SIDE_FRAME[frame];
  const turned = !!measured && !measured.upright;
  if (!fr && !LB_BAR_FRAME[frame] && !measured && frame !== 'showsaga' && frame !== 'showtoken' && frame !== 'showbare' && frame !== 'showpw') return null;
  // A card printed on its side is read turned upright, as the battlefield shows it
  const W = turned ? img.naturalHeight : img.naturalWidth, H = turned ? img.naturalWidth : img.naturalHeight;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  if (turned) { g.translate(W, 0); g.rotate(Math.PI / 2); }
  else if (measured?.half) { g.translate(W, H); g.rotate(Math.PI); }      // a flipped flip card
  g.drawImage(img, 0, 0);
  if (turned || (measured?.half)) g.setTransform(1, 0, 0, 1, 0, 0);
  const d = g.getImageData(0, 0, W, H).data;       // throws if the image is not readable
  _lbSeen = { d, W, H, patches: new Map() };
  if (measured) return _liveBgAnalyzeSide(d, W, H, frame, hasPt);
  // A showcase or borderless Saga ('showsaga') is read as a Saga when it has the Saga frame: the type bar
  // at its height and a plain, pale text column.
  if (frame === 'showsaga') {
    const bar = _lbFindBar(d, W, H), col = _lbRegion(d, W, H, [0.08, 0.14, 0.47, 0.80]);
    if (!bar || Math.abs(bar[0] / H - 0.848) > 0.02 || col.plain < 0.5 || col.light) return _liveBgAnalyzeOwn(d, W, H, line, hasPt, hasText, false, 'saga');
    return _liveBgAnalyzeBar(d, W, H, 'saga', hasPt, hasText);
  }
  // A planeswalker ('showpw') has its box rewritten when its type bar and loyalty shields are found, on any of its frames.
  if (frame === 'showpw') {
    const bar = _lbPwBar(d, W, H);
    const res = _liveBgAnalyzeBar(d, W, H, 'pw', hasPt, hasText, bar);
    return res.ground ? res : _liveBgAnalyzeOwn(d, W, H, line, false, hasText, true);
  }
  // A full-art, textless or borderless token ('showtoken') is read as a token when it has the token frame:
  // a pale type bar with dark words, and its power and toughness on a plate in the usual corner.
  if (frame === 'showtoken') {
    const bar = _lbFindBar(d, W, H, true);
    if (!bar) return null;
    const rb = _lbRegion(d, W, H, [0.075, (bar[0] + 2) / H, 0.86, (bar[1] - 1) / H]);
    if (rb.plain < 0.5 || rb.light) return null;
    if (hasPt) {
      const rp = _lbRegion(d, W, H, LB_BAR_FRAME.token.plate);
      if (rp.plain < 0.5 || rp.thin < 30 || rp.light) return null;
    }
    // (A text box under the bar has a line down each side, else the words are set elsewhere: Icingdeath sld 1018.)
    const u = LB_BAR_FRAME.token.under;
    if (hasText && bar[1] < H * 0.80) {
      const ya = Math.round(bar[1] + (u[3] * H - bar[1]) * 0.2), yb = Math.round(bar[1] + (u[3] * H - bar[1]) * 0.8), rg = Math.round(0.022 * W);
      if (_lbEdge(d, W, H, 'l', Math.round(u[0] * W), rg, ya, yb) === null || _lbEdge(d, W, H, 'r', Math.round(u[2] * W), rg, ya, yb) === null) return null;
    }
    return _liveBgAnalyzeBar(d, W, H, 'token', hasPt, hasText, bar);
  }
  // A textless printing ('showbare') has no text box. Most creatures print power and toughness on the usual
  // plate, some a type line near the foot, white on a dark bar: each is rewritten in place where found, else drawn.
  if (frame === 'showbare') {
    const f15 = LB_FRAME['2015'], px = (v, dim) => Math.round(v * dim);
    const res = { aspect: H / W, light: {}, dim: {} };
    if (hasPt) {
      // (The digits fill the plate: fewer strokes than a "1/1", or a quarter of them in its top rows, is
      // a plate printed higher. Traveling Chocobo fin 551f.)
      const f = f15.plate, rp = _lbRegion(d, W, H, f);
      const top = _lbRegion(d, W, H, [f[0], f[1], f[2], f[1] + (f[3] - f[1]) * 0.13]);
      if (rp.plain >= 0.5 && rp.thin >= 160 && top.thin <= rp.thin * 0.25) {
        const [a, b, c, e] = _lbBox(f, W, H);
        res.pt = _lbRect(a, b, c, e, W, H, _lbErase(d, W, H, a, b, c, e, px(0.03, W), 2, 2, null, true, rp.light ? 'adapt' : false));
        res.light.pt = rp.light; res.dim.pt = !rp.light && rp.med < 115;
      }
    }
    // (A land of trk has its type line, white on black, in the panel at the foot.)
    if (page === 'panel') {
      res.type = _lbFill(d, W, H, new Uint8Array(W * H), px(.14, W), px(.848, H), px(.86, W), px(.897, H), null, () => true).rect;
      res.light.type = true;
      return res;
    }
    // The dark bar is the pale bar of the image's negative, its top looked for between 80% and 88% of the
    // height only (lower, the collector line's black band has "words" too; higher is art).
    const neg = new Uint8ClampedArray(d.length);
    for (let i = 0; i < d.length; i++) neg[i] = (i & 3) === 3 ? 255 : 255 - d[i];
    // (ind: the card is a land. Textless shock lands of trk print the type line lower, under a striped band
    // taken for the bar: a land's type bar stays a drawn one.)
    const bar = ind ? null : _lbFindBar(neg, W, H, true, 0.80, 0.88);
    if (bar) {
      const g = [0.075, (bar[0] + 2) / H, 0.86, (bar[1] - 1) / H], ry = _lbRegion(d, W, H, g);
      if (ry.plain >= 0.5 && ry.light && ry.med <= 70) {
        const a = px(g[0], W), b = bar[0] + 2, c = px(g[2], W), e = bar[1] - 1;
        res.type = _lbRect(a, b, c, e, W, H, _lbErase(d, W, H, a, b, c, e, px(0.05, W), 3, 2, null, true, 'adapt'));
        res.light.type = true;
      }
    }
    return res.pt || res.type ? res : null;
  }
  if (!fr) return _liveBgAnalyzeBar(d, W, H, frame, hasPt, hasText);
  const px = (f, dim) => Math.round(f * dim);
  const res = { aspect: H / W };
  // A showcase or borderless printing is read as the usual frame only when it has a text box there: a
  // line along its top and a plain ground (or, for a see-through box over the art, plain enough with a
  // line on every side and a type bar and P/T box in place). The print may be white on a dark box.
  let lightText = false, lightType = fr.light, lightPt = fr.light;
  let typeDy = null;
  // Which regions print light; and which are dim (dark print on a dark box, as on the black and white
  // werewolves of 2021: the blue of a changed word is lost there)
  const setLight = (rt, ry, rp) => {
    lightText = rt.light; lightType = ry.light; lightPt = rp.light;
    res.light = { text: lightText, type: lightType, pt: lightPt };
    const dim = r => !r.light && r.med < 115;
    res.dim = { text: dim(rt), type: dim(ry), pt: dim(rp) };
  };
  if (show && (page === 'low' || page === 'zine')) return _liveBgAnalyzeOwn(d, W, H, line, hasPt, hasText, false, page);
  if (show) {
    const t = fr.text, rg = px(0.022, W);
    const edge = (s, g, a, b) => _lbEdge(d, W, H, s, g, rg, a, b) !== null;
    const top = edge('t', px(t[1], H), px(0.25, W), px(0.75, W));
    const all = top && edge('l', px(t[0], W), px(0.69, H), px(0.86, H)) && edge('r', px(t[2], W), px(0.69, H), px(0.86, H)) && edge('b', px(t[3], H), px(0.25, W), px(0.43, W));
    const rt = _lbRegion(d, W, H, [t[0] + 0.03, t[1] + 0.02, t[2] - 0.03, t[3] - 0.04]);
    const ry = _lbRegion(d, W, H, fr.type), rp = _lbRegion(d, W, H, fr.plate);
    // (A see-through type bar over the art, or a long type line on a dark bar, is less plain: enough when
    // the text box is plain with a line on every side. Baleful Strix sld 2070, Toski khm 319.)
    const barPlain = ry.plain >= 0.38;
    const ok = top && (barPlain ? (rt.plain >= 0.55 || (all && rt.plain >= 0.33 && (!hasPt || rp.plain >= 0.6)))
      : (all && ry.plain >= 0.30 && rt.plain >= 0.55));
    const own = () => _liveBgAnalyzeOwn(d, W, H, page === 'l' || page === 'r' ? '' : line, hasPt, hasText, false, page);
    if (page === 'shards' || !ok) return own();
    // (A see-through box or bar must have a type line too: a poster-like printing can have lines and plain ground.)
    typeDy = _lbTypeShift(d, W, H, fr.type, ry.light, page === 'ext');
    if ((rt.plain < 0.55 || !barPlain || page === 'ext') && typeDy === null) return own();
    // (A type line far from its place, or no digits on the P/T plate: a frame of its own.)
    if (typeDy !== null && Math.abs(typeDy) > 0.022 * H) return own();
    if (hasPt && rp.thin < 30) return own();
    setLight(rt, ry, rp);
  }
  if (fr.fixed) {
    const ry = _lbRegion(d, W, H, fr.type), rp = hasPt ? _lbRegion(d, W, H, fr.plate) : { light: false, med: 255 };
    // (The two-colour lands of 2007 print their rules in white on a dark,
    // see-through box. Graven Cairns, Grove of the Burnwillows.)
    const t = fr.text, rt = _lbRegion(d, W, H, [t[0] + 0.03, t[1] + 0.02, t[2] - 0.03, t[3] - 0.04]);
    setLight(rt, ry, rp);
    // (White print on a pale bar, as on this frame's lands: the yellow of a
    // changed word is lost there, the blue is not.)
    res.mid = { type: ry.light && ry.med >= 140, pt: rp.light && rp.med >= 140 };
    res.ptBelow = true;        // nothing of the P/T box is in the text box
  }

  // Text box: each side from its border line, else the measured place; the patch stays inside by a margin
  // the printed text never enters.
  const t = fr.text, range = px(0.022, W);
  const [midX0, midX1, midY0, midY1] = _lbMid(t, W, H);
  const lowX1 = px(t[0] + (t[2] - t[0]) * 0.42, W);          // clear of the stamp and the P/T box
  const side = (s, guess, a, b, found, missed) => {
    let e = _lbEdge(d, W, H, s, guess, range, a, b, show);
    const inward = (s === 'l' || s === 't') ? 1 : -1;
    // (Such a box may be larger than the usual one, its words starting where the usual side would be: a
    // "line" found inside the usual place is the words' own margin, not a border.)
    if (show && e !== null && (e - guess) * inward > 3) e = null;
    // (On a showcase or borderless printing a line may be two or three pixels thick and pale: start further in.)
    return e === null ? guess + inward * (show ? 3 : missed) : e + inward * (show ? found + 2 : found);
  };
  // The first line can start 2 px under the box's top line, and an italic capital reaches 4 px left of the
  // text's margin. Where the top or left line was found, the patch starts right inside it and what is
  // dark along that side is print, not frame.
  const found = (s, guess, a, b) => _lbEdge(d, W, H, s, guess, range, a, b, show) !== null;
  const topFound = found('t', px(t[1], H), midX0, midX1), leftFound = found('l', px(t[0], W), midY0, midY1);
  // (A line's last letter can end a pixel or two from the right line, the tail of a "y" closer still: where
  // that line was found, only a shape there taller than a line of print is frame, 'v'. Thespian's Stage 2xm.)
  const rightFound = found('r', px(t[2], W), midY0, midY1);
  const x0 = fr.fixed ? px(t[0], W) : side('l', px(t[0], W), midY0, midY1, 2, 8), x1 = fr.fixed ? px(t[2], W) : side('r', px(t[2], W), midY0, midY1, 4, 8) + 1;
  const y0 = fr.fixed ? px(t[1], H) : side('t', px(t[1], H), midX0, midX1, 2, 8), y1 = fr.fixed ? px(t[3], H) : side('b', px(t[3], H), midX0, lowX1, /^[lrv]/.test(page) ? 2 : 4, 8) + 1;
  // (A page's reminder text often fills it: the tail of a "p" in its last line ends 3 px above the page's
  // foot and a patch that stopped there took it for frame, so a page's patch runs 2 px further down.)
  const keep = (hasPt && fr.cut) ? [px(fr.cut[0], W), px(fr.cut[1], H)] : null;
  if (page === 'l') res.ptBelow = true;
  // (A see-through box lets the art's bright specks in along every side: on a showcase or borderless
  // printing only the stamp at the foot is frame. The future frame's bowed sides come into the patch anywhere.)
  const seeds = fr.fixed ? 'lrtb' : show ? 'b' : (page === 'l' ? 'R' : rightFound ? 'v' : 'r') + 'b' + (topFound ? '' : 't') + (leftFound ? '' : 'l');
  res.text = _lbRect(x0, y0, x1, y1, W, H, _lbErase(d, W, H, x0, y0, x1, y1, px(0.02, W), px(0.02, W), 3, keep, seeds, lightText ? 'adapt' : false, page === 'm' ? 'seam' : true));

  if (fr.type) {
    // (After a colour indicator the line starts 4.7% of the card further in and a long one ends nearer the
    // set symbol. The future frame prints no indicator dot: Dryad Arbor.)
    if (fr.fixed) ind = false;
    const f = fr.type, a = px(f[0] + (ind ? 0.047 : 0), W), c = px(f[2] + (ind ? 0.03 : 0), W);
    // (The back face of a double-faced card prints its type line in white on a darkened bar.)
    if (ind && !show && !fr.light) {
      lightType = _lbRegion(d, W, H, [f[0] + 0.047, f[1], f[2], f[3]]).light;
      if (lightType) res.light = { text: false, type: true, pt: false };
    }
    // (A showcase frame may print its type line a little higher or lower.)
    const dy = typeDy || 0;
    const b = px(f[1], H) + dy, e = px(f[3], H) + dy;
    res.type = _lbRect(a, b, c, e, W, H, _lbErase(d, W, H, a, b, c, e, px(0.05, W), 3, 2, null, fr.typeSeeds || (show ? false : 'bar'), lightType === true ? 'adapt' : lightType));
  }
  // The title bar, when the name has changed (cost: the number of mana symbols, -1 when it is the printed one). Not on a showcase printing.
  if (fr.name && !show && cost >= 0) {
    const f = fr.name, a = px(f[0], W), b = px(f[1], H), e = px(f[3], H);
    const c = _lbNameEnd(d, W, H, a, b, px(f[2], W), e, cost);
    if (c !== null && c - a > W * 0.3) {
      res.name = _lbRect(a, b, c, e, W, H, _lbErase(d, W, H, a, b, c, e, px(0.05, W), 3, 2, null, fr.light ? 'r' : 'bar', fr.light || false));
    }
  }
  if (fr.plate && hasPt) {
    const [a, b, c, e] = _lbBox(fr.plate, W, H);
    res.pt = _lbRect(a, b, c, e, W, H, _lbErase(d, W, H, a, b, c, e, px(0.03, W), fr.light ? 3 : 2, 2, null, fr.light ? 'none' : true, (show || fr.fixed) && lightPt ? 'adapt' : lightPt));
  }
  return res;
}

/* ---- Printings with a frame of their own: words straight on the art, on a dark or see-through box, on a box a little off its place. The type
   line is found by its own width (its words are known), and what is under the words is filled in from what shows around them. ---- */

/* Where a line of print is: 1 light print, 2 dark print (thinner than 10 px of 488, and 50 off what is on both sides of it). */
function _lbPrint(d, W, H, y0, y1) {
  const m = new Uint8Array(W * H);
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) {
    for (let x = 6; x < W - 6; x++) {
      const at = (y * W + x) * 4, l = _lbLum(d, at), a = _lbLum(d, at - 12), b = _lbLum(d, at - 20), c = _lbLum(d, at + 12), e = _lbLum(d, at + 20);
      if (l > 165 && l - Math.max(Math.min(a, b), Math.min(c, e)) > 50) m[y * W + x] = 1;
      else if (l < 110 && Math.min(Math.max(a, b), Math.max(c, e)) - l > 50) m[y * W + x] = 2;
    }
  }
  return m;
}

/* The type line, whose printed words are `line`: { y, h, x0, x1, light } in pixels, or null. Each height is judged by how well a run of print from the
   left margin has the width those words need, by the empty rows over and under it, and by how near the usual place it is. A poster has none. */
let _lbRuler = null;
function _lbFindLine(d, W, H, m, line, low) {
  if (!line) return null;
  const walker = /Planeswalker/.test(line);
  _lbRuler = _lbRuler || document.createElement('canvas').getContext('2d');
  _lbRuler.font = '700 100px Palatino, Georgia, serif';
  const ems = _lbRuler.measureText(line).width / 100, h = Math.round(.024 * H), gap = (/\u2014/.test(line) ? .075 : .035) * W, found = [];
  for (const sliver of [false, true]) if (!found.length) for (let y = Math.round((low === 'saga' ? .75 : low ? .645 : .47) * H); y < (low === 'saga' ? .89 : low ? .72 : /\bLand\b/.test(line) ? .73 : .67) * H; y++) for (const k of [1, 2]) {
    let start = -1, last = -1, n = 0;
    for (let x = Math.round(.055 * W); x < .95 * W; x++) {
      let c = 0;
      for (let q = y; q < y + h; q++) if (m[q * W + x] === k) c++;
      if (c < 2) continue;
      // (If nothing was found: a sliver of print with nothing right after it is the frame's own line.)
      if (sliver && start >= 0 && last - start < 5 && x - last > 4) { start = -1; n = 0; }
      if (start < 0) { if (x > (low === 'low' ? .2 : .13) * W) break; start = x; } else if (x - last > gap) break;
      last = x; n++;
    }
    if (start < 0 || n < 8) continue;
    const row = (q) => { let c = 0; for (let x = start; x <= last; x++) if (m[q * W + x] === k) c++; return c / (last - start + 1); };
    let mid = 0;
    for (let q = y + 4; q < y + h - 4; q++) mid += row(q) / (h - 8);
    const off = (row(y - 2) + row(y - 1) + row(y + h) + row(y + h + 1)) / 4;
    const score = (mid - 1.2 * off) * 1.5 + n / (last - start + 1) * .5 - Math.abs(Math.log((last - start) / ems / W / .0425)) * 1.6 - Math.abs(y / H - .575) * .6;
    if (score > (low === 'saga' ? .4 : low ? .15 : /\bLand$/.test(line) && y > .56 * H ? .27 : walker && y > .505 * H && y < .535 * H ? .2 : y > .555 * H && y < .645 * H ? .33 : .45)) found.push({ y, h, x0: start, x1: last, light: k === 1, score });
  }
  if (!found.length) return null;
  // (The lines of the rules under it can have its width too: it is the uppermost that fits nearly as well as the best, and the best of the heights around that one.)
  const least = Math.max(...found.map(f => f.score)) - (walker ? .4 : .3), top = found.find(f => f.score >= least);
  return found.filter(f => f.y < top.y + h * .6).reduce((a, b) => (b.score > a.score ? b : a));
}

/* The part x0..x1, y0..y1 of the image with its print filled in from what is around it, each gap from the nearest things that show (a pyramid of
   halved images). in(x, y): may this pixel be print at all; solid(x, y): it is to be filled whatever it is. { url, lum: how bright what is left is }. */
function _lbFill(d, W, H, m, x0, y0, x1, y1, may, solid, reach = 20) {
  const w = x1 - x0, h = y1 - y0, hide = new Uint8Array(w * h);
  const grow = (from, rx, ry) => {
    const out = new Uint8Array(from);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (from[y * w + x]) {
      for (let b = Math.max(0, y - ry); b <= Math.min(h - 1, y + ry); b++) out.fill(1, b * w + Math.max(0, x - rx), b * w + Math.min(w - 1, x + rx) + 1);
    }
    return out;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[(y + y0) * W + x + x0] && (!may || may(x + x0, y + y0))) hide[y * w + x] = 1;
  const fill = (mask) => {
    let cur = { w, h, v: new Float32Array(w * h * 4) };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = y * w + x, at = ((y + y0) * W + x + x0) * 4;
      if (!mask[k]) { cur.v[k * 4] = d[at]; cur.v[k * 4 + 1] = d[at + 1]; cur.v[k * 4 + 2] = d[at + 2]; cur.v[k * 4 + 3] = 1; }
    }
    const down = [cur];
    while (cur.w > 1 || cur.h > 1) {
      const nw = (cur.w + 1) >> 1, nh = (cur.h + 1) >> 1, v = new Float32Array(nw * nh * 4);
      for (let y = 0; y < cur.h; y++) for (let x = 0; x < cur.w; x++) {
        const a = (y * cur.w + x) * 4, b = ((y >> 1) * nw + (x >> 1)) * 4, t = cur.v[a + 3];
        for (let c = 0; c < 3; c++) v[b + c] += cur.v[a + c] * t;
        v[b + 3] += t;
      }
      for (let k = 0; k < v.length; k += 4) if (v[k + 3]) { for (let c = 0; c < 3; c++) v[k + c] /= v[k + 3]; v[k + 3] = Math.min(1, v[k + 3] / 2); }
      down.push(cur = { w: nw, h: nh, v });
    }
    for (let i = down.length - 2; i >= 0; i--) {
      const a = down[i], b = down[i + 1];
      for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
        const k = (y * a.w + x) * 4, t = a.v[k + 3];
        if (t >= 1) continue;
        const u = Math.max(0, Math.min(b.w - 1, x / 2 - .25)), q = Math.max(0, Math.min(b.h - 1, y / 2 - .25)), ux = Math.floor(u), qy = Math.floor(q), fx = u - ux, fy = q - qy;
        const ux2 = Math.min(b.w - 1, ux + 1), qy2 = Math.min(b.h - 1, qy + 1);
        for (let c = 0; c < 3; c++) {
          const under = (b.v[(qy * b.w + ux) * 4 + c] * (1 - fx) + b.v[(qy * b.w + ux2) * 4 + c] * fx) * (1 - fy) + (b.v[(qy2 * b.w + ux) * 4 + c] * (1 - fx) + b.v[(qy2 * b.w + ux2) * 4 + c] * fx) * fy;
          a.v[k + c] = a.v[k + c] * t + under * (1 - t);
        }
        a.v[k + 3] = 1;
      }
    }
    return down[0].v;
  };
  // Twice: what stands out from the first filling near the print is print too (the disc of a mana symbol, a shadow).
  let mask = grow(hide, 3, 3);
  if (solid) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (solid(x + x0, y + y0)) mask[y * w + x] = 1;
  let v = fill(mask);
  const near = grow(hide, reach, 4), more = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = y * w + x, at = ((y + y0) * W + x + x0) * 4;
    if (near[k] && !mask[k] && (!may || may(x + x0, y + y0)) && (Math.abs(_lbLum(d, at) - (v[k * 4] * 77 + v[k * 4 + 1] * 150 + v[k * 4 + 2] * 29) / 256) > 38 || Math.abs(d[at + 2] - v[k * 4 + 2]) > 55)) more[k] = 1;
  }
  const wider = grow(more, 2, 2);
  mask = mask.map((b, k) => b | wider[k]);
  v = fill(mask);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d'), img = g.createImageData(w, h), lums = [];
  // (Its edge is soft: a pixel beside what was filled is half of each.)
  for (let k = 0; k < w * h; k++) {
    if (!(k % 7)) lums.push((v[k * 4] * 77 + v[k * 4 + 1] * 150 + v[k * 4 + 2] * 29) / 256);
    if (!mask[k]) continue;
    const x = k % w, soft = (x && !mask[k - 1]) || (x < w - 1 && !mask[k + 1]) || (k >= w && !mask[k - w]) || (k < w * (h - 1) && !mask[k + w]);
    for (let c = 0; c < 3; c++) img.data[k * 4 + c] = v[k * 4 + c];
    img.data[k * 4 + 3] = soft ? 150 : 255;
  }
  g.putImageData(img, 0, 0);
  return { rect: _lbRect(x0, y0, x1, y1, W, H, _lbPatch(cv, img)), lum: _lbMedian2(lums, .5) };
}

/* Such a printing. line: the type line as printed; walker: a planeswalker, whose loyalty shields are drawn anew; page: 'low', the lands of eos and the planets of eoe, whose type line is under
   the name in a panel at the foot; 'saga'; 'two', a land with another side, named under the box; 'trek'; 'zine', the cards of slz, which print words at the foot on paper, or white on black, and the type line by the name:
   a new one is written over the words. */
function _liveBgAnalyzeOwn(d, W, H, line, hasPt, hasText, walker, page) {
  if (page === 'art') return null;
  const px = (v, dim) => Math.round(v * dim), m = _lbPrint(d, W, H, px(page === 'saga' ? .1 : .45, H), px(.95, H));
  if (page === 'zine') {
    const res = { aspect: H / W, light: {}, dim: {}, ptBelow: true };
    // (Each row in the colour of its margins: some are printed over with stripes.)
    const put = (k, x0, y0, x1, y1) => {
      const cv = document.createElement('canvas'), top = px(y0, H), h = px(y1, H) - top;
      cv.width = 1; cv.height = h;
      const g = cv.getContext('2d'), img = g.createImageData(1, h), lums = [];
      for (let y = 0; y < h; y++) {
        const at = [...Array(12).keys()].flatMap(i => [i + px(.025, W), i + px(.95, W)]).map(x => ((y + top) * W + x) * 4).sort((a, b) => _lbLum(d, a) - _lbLum(d, b))[12];
        for (let c = 0; c < 3; c++) img.data[y * 4 + c] = d[at + c];
        img.data[y * 4 + 3] = 255;
        lums.push(_lbLum(d, at));
      }
      g.putImageData(img, 0, 0);
      res[k] = _lbRect(px(x0, W), top, px(x1, W), top + h, W, H, cv.toDataURL());
      res.light[k] = _lbMedian2(lums, .5) < 128;
    };
    put('type', .05, .648, .95, .69);
    if (hasText) put('text', .05, .69, hasPt ? .75 : .95, .905);
    if (hasPt) put('pt', .75, .69, .97, .905);
    return res;
  }
  const at = _lbFindLine(d, W, H, m, line, page === 'low' || page === 'saga' ? page : '');
  if (!at) return null;
  // (The panels of Star Trek have their place; the words are after the bend on their left.)
  const trek = page === 'trek' && at.x0 > .12 * W && at.y > .55 * H && at.y < .6 * H;
  if (trek) Object.assign(at, { y: px(.567, H), h: px(.031, H), x0: px(.155, W) });
  const res = { aspect: H / W, barTop: (at.y - 3) / H, light: {}, dim: {}, own: true };
  // (On a ground neither dark nor pale the ink is the print's own: white with a black outline on the art, black on a grey box.)
  const inkLight = (lum, y0, y1, x0 = .07) => {
    if (lum < 105 || lum > 175) return lum < 105;
    let white = 0, black = 0;
    for (let y = y0; y < y1; y++) for (let x = px(x0, W); x < .93 * W; x++) if (m[y * W + x]) { const l = _lbLum(d, (y * W + x) * 4); if (l > 205) white++; else if (l < 40) black++; }
    return white > black * .4;
  };
  const put = (k, got, y0, y1, x0) => { res[k] = got.rect; res.light[k] = inkLight(got.lum, y0, y1, x0); };
  // (Where the bar ends right under its words, what is under it is no part of it.)
  const rowLum = (y) => { const all = []; for (let x = at.x0; x < at.x1; x++) all.push(_lbLum(d, (y * W + x) * 4)); return _lbMedian2(all, .5); };
  const under = Math.abs(rowLum(at.y - 3) - rowLum(at.y + at.h + 4)) > 60 ? 0 : 5;
  put('type', _lbFill(d, W, H, m, px(trek ? .145 : .06, W), at.y - 4, px(.87, W), at.y + at.h + under, () => false, (x, y) => x > at.x0 - 6 && x < at.x1 + 6 && y > at.y - 3 && y < at.y + at.h + 3), at.y, at.y + at.h);
  if (page === 'saga') {
    // (The chapters are in a column over the type line; their badges, on its left side, stay.)
    if (hasText) put('text', _lbFill(d, W, H, m, px(.128, W), px(.112, H), px(.49, W), at.y - px(.02, H)), px(.12, H), at.y - 10);
    return res;
  }
  const foot = at.y + at.h + px(walker ? .02 : .012, H);
  if (walker) {
    // The strip where the shields are is filled whole, from the first row with one to the last; not the loyalty at the foot.
    const y1 = px(.905, H), strip = px(.155, W), corner = (x, y) => x > .83 * W && y > .88 * H, rows = [];
    for (let y = foot; y < y1; y++) { let n = 0; for (let x = px(.055, W); x < px(.125, W); x++) if (m[y * W + x]) n++; if (n > 3) rows.push(y); }
    if (rows.length < 8) return null;
    const from = rows[0] - px(.022, H), to = rows[rows.length - 1] + px(.022, H), x0 = px(.036, W), x1 = px(.93, W);
    const got = _lbFill(d, W, H, m, x0, foot, x1, y1, (x, y) => !corner(x, y), (x, y) => x > .04 * W && x < strip && y >= from && y <= to, 70);
    res.ground = got.rect;
    res.light.text = inkLight(got.lum, foot, y1);
    res.text = { x: .043, y: foot / H, w: .879, h: .882 - foot / H, url: '' };
    return res;
  }
  // (A two-faced land prints what its other side makes under the box.)
  const y1 = px(page === 'two' ? .855 : .925, H), corner = (x, y) => hasPt && x > .765 * W && y > .885 * H;
  // (The stamp at the foot, in the middle, is no print.)
  const stamp = (x, y) => y > .898 * H && Math.abs(x / W - .5) < .055;
  if (hasText) put('text', _lbFill(d, W, H, m, page === 'low' ? at.x0 - 8 : px(trek ? .135 : .065, W), foot, px(.935, W), y1, (x, y) => !corner(x, y) && !stamp(x, y)), foot, y1);
  if (hasPt) put('pt', _lbFill(d, W, H, m, px(.785, W), px(.893, H), px(.935, W), px(.943, H)), px(.893, H), px(.943, H), .79);
  return res;
}

/* What a card's picture says of where its words go, or null. Printings that are only tried ("show…") are read a second time with the patches on them: where
   some of the old type line still shows, or the words would be hard to tell from their ground, the reading is not clean and the glass is better. */
let _lbSeen = null;
function _lbPatch(cv, img) {
  const url = cv.toDataURL('image/png');
  if (_lbSeen) _lbSeen.patches.set(url, img);
  return url;
}
function _liveBgAnalyze(img, frame, ...rest) {
  _lbSeen = null;
  const res = _liveBgRead(img, frame, ...rest), seen = _lbSeen;
  _lbSeen = null;
  return res && seen && /^show/.test(frame) && !_lbClean(seen, res, rest[5] || '') ? null : res;
}
function _lbClean({ d, W, H, patches }, res, line) {
  const on = new Uint8ClampedArray(d), boxes = {};
  for (const k of ['ground', 'text', 'type']) {
    const r = res[k], patch = r && patches.get(r.url);
    if (!patch) continue;
    const x0 = Math.round(r.x * W), y0 = Math.round(r.y * H), w = patch.width, h = patch.height;
    boxes[k] = { x0, y0, x1: x0 + w, y1: y0 + h };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4, q = ((y0 + y) * W + x0 + x) * 4, a = patch.data[p + 3] / 255;
      for (let c = 0; c < 3; c++) on[q + c] = patch.data[p + c] * a + on[q + c] * (1 - a);
    }
  }
  const t = boxes.type, words = boxes.text || boxes.ground;
  // (A text box that begins well below the type line: the line was taken from the art above its bar.)
  if (t && words && words.y0 - t.y1 > .028 * H) return false;
  if (t) {
    const m = _lbPrint(on, W, H, t.y0, t.y1);
    const was = _lbPrint(d, W, H, t.y0, t.y1), all = (t.x1 - t.x0 - 4) * (t.y1 - t.y0 - 4);
    let left = 0, print = 0;
    for (let y = t.y0 + 2; y < t.y1 - 2; y++) for (let x = t.x0 + 2; x < t.x1 - 2; x++) { if (m[y * W + x]) left++; if (was[y * W + x]) print++; }
    // (Some of the old line is still there; or there was hardly any print where the line should have been.)
    if (left > .036 * all || print < (.006 + .002 * line.length) * all) return false;
  }
  for (const k of ['text', 'type']) {
    const b = boxes[k];
    if (!b || !res.light) continue;
    let sum = 0, n = 0;
    for (let y = b.y0 + 4; y < b.y1 - 4; y += 2) for (let x = b.x0 + 6; x < b.x1 - 6; x += 2) { sum += _lbLum(on, (y * W + x) * 4); n++; }
    if (res.light[k] ? sum / n > 158 : sum / n < (k === 'text' ? 140 : 125)) return false;
  }
  return true;
}

/* ---- Glass: where the words of a card can't be put in their own places, they are set on glass made of its own picture (_glassHtml, ui-battlefield.js).
   Two pictures of the whole card: `soft`, a little out of focus, in which the sharp picture ends, and `deep`, its colors alone, darkened or
   paled until words can be read on them anywhere. A piece of glass shows its own part of them, so the colors of the picture run on under it. ---- */

/* A picture of floats, w by h by 3, blurred: three boxes of 2r + 1, one after another, are as good as a lens. */
function _lbBlur(v, w, h, r) {
  const pass = (from, n, m, step, next) => {
    const to = new Float32Array(from.length), k = 2 * r + 1;
    for (let j = 0; j < m; j++) for (let c = 0; c < 3; c++) {
      const at = (i) => (j * next + Math.max(0, Math.min(n - 1, i)) * step) * 3 + c;
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += from[at(i)];
      for (let i = 0; i < n; i++) { to[at(i)] = sum / k; sum += from[at(i + r + 1)] - from[at(i - r)]; }
    }
    return to;
  };
  for (let i = 0; i < 3; i++) v = pass(pass(v, w, h, 1, w), h, w, w, 1);
  return v;
}

/* Where the print on the lower part of a card begins, in its height: the uppermost rows with as much fine print in them as a line of words has.
   (Fine lines in the art count as print: too high a guess hides a little more of the picture, too low a one would leave words half covered.) */
function _printTop({ w, h, d }) {
  const from = Math.round(.5 * h), to = Math.round(.93 * h), m = _lbPrint(d, w, h, from, to), rows = [];
  for (let y = from; y < to; y++) { let n = 0; for (let x = Math.round(.07 * w); x < .93 * w; x++) if (m[y * w + x]) n++; rows.push(n / (.86 * w)); }
  const at = rows.findIndex((r, i) => i + 7 < rows.length && rows.slice(i, i + 7).reduce((a, b) => a + b, 0) / 7 > .045);
  // (corner: the top of what is printed in the lower right corner, its power and toughness as a rule: a new one covers it)
  const inked = (y) => { let n = 0; for (let x = Math.round(.8 * w); x < .955 * w; x++) if (m[y * w + x]) n++; return n > 2; };
  let y = Math.round(.9 * h), last = y;
  for (; y > .85 * h && last - y < 5; y--) if (inked(y)) last = y;
  return { print: at < 0 ? 1 : (from + at) / h - .012, corner: last > .858 * h ? last / h - .012 : 0 };
}

function _liveGlass(img, page) {
  const side = page === 'side', H0 = side ? img.naturalWidth : img.naturalHeight, W0 = side ? img.naturalHeight : img.naturalWidth;
  const read = (w) => {
    const h = Math.round(w * H0 / W0), cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    // (As the battlefield shows it: a card printed on its side upright, a flipped flip card turned around.)
    if (side) { g.translate(w, 0); g.rotate(Math.PI / 2); g.drawImage(img, 0, 0, h, w); }
    else { if (page === 'half') { g.translate(w, h); g.rotate(Math.PI); } g.drawImage(img, 0, 0, w, h); }
    const d = g.getImageData(0, 0, w, h).data, v = new Float32Array(w * h * 3);
    for (let i = 0, k = 0; i < d.length; i += 4) { v[k++] = d[i]; v[k++] = d[i + 1]; v[k++] = d[i + 2]; }
    return { w, h, v, d };
  };
  const url = (w, h, v) => {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d'), out = g.createImageData(w, h);
    for (let i = 0, k = 0; i < out.data.length; i += 4) { for (let c = 0; c < 3; c++) out.data[i + c] = v[k++]; out.data[i + 3] = 255; }
    g.putImageData(out, 0, 0);
    return `url(${cv.toDataURL()})`;
  };
  const a = read(244), b = read(122), lum = (v, k) => (v[k] * 77 + v[k + 1] * 150 + v[k + 2] * 29) / 256;
  const near = _lbBlur(b.v, b.w, b.h, 4), far = _lbBlur(near, b.w, b.h, 14);
  const tint = (pale) => {
    const out = new Float32Array(near.length);
    for (let k = 0; k < out.length; k += 3) {
      const c = [0, 1, 2].map(i => near[k + i] * .5 + far[k + i] * .5), l = c[0] * .3 + c[1] * .59 + c[2] * .11;
      // (Its brightness is brought into a narrow band, its color kept.)
      const to = pale ? 212 + l / 255 * 30 : 26 + l / 255 * 44, vivid = pale ? .42 : Math.min(1.1, to / Math.max(l, 24) * 1.9);
      for (let i = 0; i < 3; i++) out[k + i] = Math.max(0, Math.min(255, to + (c[i] - l) * vivid));
    }
    return out;
  };
  // How bright the picture is where each piece goes: pale glass with dark words on a bright one.
  const bright = ([x0, y0, x1, y1]) => {
    const all = [];
    for (let y = Math.round(y0 * b.h); y < y1 * b.h; y++) for (let x = Math.round(x0 * b.w); x < x1 * b.w; x++) all.push(lum(far, (y * b.w + x) * 3));
    return _lbMedian2(all, .5) > 148;
  };
  const pale = { melt: bright([.06, .6, .94, .92]), pt: bright([.78, .87, .96, .95]), name: bright([.06, .03, .94, .11]), gain: bright([.1, .4, .9, .56]) };
  return { ...(side ? {} : _printTop(read(488))), soft: url(a.w, a.h, _lbBlur(a.v, a.w, a.h, 2)), deep: url(b.w, b.h, tint(false)), pale, milk: Object.values(pale).some(Boolean) ? url(b.w, b.h, tint(true)) : '' };
}

/* The pieces of glass of one card, g: its two pictures, or null while (or where) they can't be had: the style sheet then blurs what is behind. */
function _glassApply(box, g) {
  const wide = box.clientWidth;
  if (!wide) return;
  box.classList.toggle('bf-glass-read', !!g);
  if (g) box.style.setProperty('--soft', g.soft);
  const ink = (el, k) => {
    if (!el) return;
    el.classList.toggle('bf-glass-pale', !!(g && g.pale[k]));
    if (g) el.style.setProperty('--deep', g.pale[k] ? g.milk : g.deep);
  };
  const pt = box.querySelector('.bf-glass-pt'), melt = box.querySelector('.bf-melt:not(.bf-melt-top)'), name = box.querySelector('.bf-melt-top'), gain = box.querySelector('.bf-live-gain');
  ink(melt, 'melt'); ink(name, 'name'); ink(gain, 'gain'); ink(pt, 'pt');
  if (pt && g && g.corner) pt.style.height = Math.max(pt.offsetHeight, pt.offsetTop + pt.offsetHeight - g.corner * box.clientHeight) + 'px';
  if (melt) _meltFit(melt, g && g.print);
  // (The part of the picture under it)
  box.querySelectorAll('.bf-glass').forEach(el => { el.style.backgroundPosition = `${(-(el.offsetLeft + el.clientLeft) / wide * 100).toFixed(2)}cqw ${(-(el.offsetTop + el.clientTop) / wide * 100).toFixed(2)}cqw`; });
}

/* The words on the melted foot of a card, as large as they can be: it begins where the usual type line is, or lower if there is less to say, and
   higher before the words get small. */
function _meltFit(melt, print) {
  const high = melt.clientHeight, side = !!melt.closest('.bf-card-sideways'), unit = melt.clientWidth / 100, scale = side ? 488 / 680 : 1;
  const type = melt.querySelector('.bf-melt-type'), text = melt.querySelector('.bf-melt-text'), pt = melt.querySelector('.bf-melt-pt');
  _liveUnscroll(text);
  text.querySelectorAll('.bf-melt-notch').forEach(n => n.remove());
  const bare = !text.textContent.trim() && !text.querySelector('img');
  melt.classList.toggle('bf-melt-bare', bare);
  type.style.fontSize = '';
  for (let k = 4.5; k >= 3.5 && type.scrollHeight > type.clientHeight * 1.01 + 1; k -= .15) type.style.fontSize = (k * scale).toFixed(2) + 'cqw';
  // (The words end over a mark at the foot of the card: Copy, Morph, the button of a Room.)
  const marks = [...(melt.closest('.bf-card')?.querySelectorAll('.bf-card-copy-badge, .bf-card-facedown-badge, .bf-room-popup-btn') || [])].map(e => e.offsetTop - unit).filter(y => y > .6 * high);
  const foot = Math.min(.945 * high, ...marks), usual = Math.max(.565, Math.min(1, print || 0)) * high, highest = (side ? .5 : .4) * high, head = type.offsetHeight + (bare ? 0 : 3.4 * unit * scale);
  // (In the card's own units, so that all of it keeps its place while the card's size changes.)
  const cqw = (px) => (px / unit).toFixed(2) + 'cqw', part = (px) => (px / high * 100).toFixed(2) + '%';
  const notches = ['a', 'b'].map(() => Object.assign(document.createElement('i'), { className: 'bf-melt-notch' }));
  let need = 0, top = 0, at = 0;
  // The words at one size: how high they are (need), where the glass begins and where they do. The corner of the power and toughness stays clear.
  const lay = (size) => {
    text.style.fontSize = (size * scale).toFixed(2) + 'cqw';
    notches.forEach(n => n.remove());
    need = bare ? 0 : text.offsetHeight;
    for (let i = 0; i < 5; i++) {
      top = Math.min(usual, foot - head - need);
      at = top + head + (foot - head - need - top) * .4;
      const corner = pt && !bare ? Math.ceil(at + need - pt.offsetTop) : 0;
      if (corner <= 0) return;
      if (!i) text.prepend(...notches);
      notches[1].style.width = cqw(pt.offsetWidth);
      notches[1].style.height = cqw(corner);
      notches[0].style.height = cqw(Math.max(0, need - corner));
      if (text.offsetHeight <= need) return;
      need = text.offsetHeight;
    }
  };
  text.style.height = 'auto';
  let size = 4.7;
  for (lay(size); top < .565 * high - 1 && size > 3.7; lay(size)) size -= .15;
  for (; top < highest && size > LIVE_FONT_LEAST; lay(size)) size = Math.max(LIVE_FONT_LEAST, size - .15);
  if (top < highest) {
    notches.forEach(n => n.remove());
    top = highest; at = top + head;
    text.style.height = part((pt ? pt.offsetTop : foot) - at);
    _liveScroll(text);
  }
  melt.style.setProperty('--melt', part(top));
  type.style.top = part(top);
  text.style.top = part(at);
}

function _liveBgPump() {
  if (_liveBgBusy || !_liveBgQueue.length) return;
  _liveBgBusy = true;
  const job = _liveBgQueue.shift();
  const finish = (result) => {
    _liveBg.set(job.key, { done: true, result });
    _liveBgBusy = false;
    applyLiveBackgrounds();
    setTimeout(_liveBgPump, 20);
  };
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    let result = null;
    try { result = job.frame === 'glass' ? _liveGlass(img, job.page) : _liveBgAnalyze(img, job.frame, job.hasPt, job.hasText, job.ind, job.page, job.cost, job.line); } catch (e) {}
    finish(result);
  };
  img.onerror = () => finish(null);
  img.src = job.src;
}

function _liveBgPlace(el, r) {
  const pct = (v) => (v * 100).toFixed(3) + '%';
  el.style.left = pct(r.x); el.style.top = pct(r.y);
  el.style.width = pct(r.w); el.style.height = pct(r.h);
  el.style.right = 'auto'; el.style.bottom = 'auto';
  el.style.maxWidth = 'none'; el.style.minWidth = '0';
  el.style.backgroundImage = r.url ? `url(${r.url})` : 'none';
  el.classList.add('bf-live-exact');
  el.classList.remove('bf-live-drawn', 'bf-live-wait');
}

function _liveBgApply(box, res) {
  // (A showcase or borderless printing may print in white on a dark box.)
  if (res.light) {
    for (const k of ['type', 'text', 'pt']) {
      const el = box.querySelector('.bf-live-' + k);
      if (!el) continue;
      el.classList.toggle('bf-live-light', !!res.light[k]);
      el.classList.toggle('bf-live-dim', !!(res.dim && res.dim[k]));
      el.classList.toggle('bf-live-mid', !!(res.mid && res.mid[k]));
    }
  }
  // A line too long for its bar is set smaller, as a printed one is, before it is cut short
  // (the line's height in pixels gives the size of a cqw).
  const fitLine = (el, rect, least) => {
    _liveBgPlace(el, rect);
    const high = rect.h * res.aspect * 100;
    el.style.lineHeight = high.toFixed(2) + 'cqw';
    el.style.fontSize = '';
    const cs = getComputedStyle(el), cqw = parseFloat(cs.lineHeight) / high, base = parseFloat(cs.fontSize) / cqw;
    // (The width the words need, unrounded and before any turn of a tapped card, not scrollWidth: on a small
    // card they overflow by less than a pixel, which scrollWidth rounds away while the line is still cut short.)
    const over = () => {
      const w0 = el.style.width, m0 = el.style.maxWidth;
      const room = parseFloat(getComputedStyle(el).width);
      el.style.width = 'max-content'; el.style.maxWidth = 'none';
      const need = parseFloat(getComputedStyle(el).width);
      el.style.width = w0; el.style.maxWidth = m0;
      return need > room + 0.1;
    };
    if (cqw > 0 && base > 0) {
      for (let k = 0.96; k >= least && over(); k -= 0.04) el.style.fontSize = (base * k).toFixed(2) + 'cqw';
    }
  };
  const type = box.querySelector('.bf-live-type');
  // ("Legendary Artifact Creature — Spacecraft" needs about two thirds of the usual size)
  if (type && res.type) fitLine(type, res.type, 0.62);
  // The name, over the title bar where it was read, else on a drawn bar there.
  const name = box.querySelector('.bf-live-name');
  if (name && res.name) fitLine(name, res.name, 0.66);
  else if (name) name.classList.add('bf-live-drawn');
  const pt = box.querySelector('.bf-live-pt:not(.bf-live-drawn)');
  if (pt && res.pt) _liveBgPlace(pt, res.pt);
  else if (pt && box.dataset.frame === 'showbare') pt.classList.add('bf-live-drawn');
  // The strip of gained abilities ends just above the type bar
  const gain = box.querySelector('.bf-live-gain');
  if (gain) {
    if (res.barTop) gain.style.bottom = ((1 - res.barTop) * 100 + 0.9).toFixed(2) + '%';
    gain.classList.remove('bf-live-wait');
    _liveFit(gain);
  }
  const ground = box.querySelector('.bf-live-ground');
  if (ground && res.ground) _liveBgPlace(ground, res.ground);
  // (A Room has a text box for each door.)
  box.querySelectorAll('.bf-live-text').forEach(text => {
    const rect = res.texts ? res.texts[+(text.dataset.half || 0)] : res.text;
    if (!rect) { text.classList.remove('bf-live-wait'); _liveFit(text); return; }
    _liveBgPlace(text, rect);
    if (res.ptBelow) text.classList.remove('bf-live-haspt');
    _liveFit(text);
  });
}

/* The largest size at which the words fit their box, never smaller than the smallest print of a real card (LIVE_FONT_LEAST): what does
   not fit then is scrolled, on the card itself. */
function _liveFit(text) {
  _liveUnscroll(text);
  const fits = () => text.scrollHeight <= text.clientHeight + 1;
  let size = parseFloat(text.style.fontSize) || 4;
  const max = parseFloat(text.dataset.max) || 4.8, min = LIVE_FONT_LEAST * (text.closest('.bf-card-sideways') ? 488 / 680 : 1);
  const set = (v) => { size = v; text.style.fontSize = v.toFixed(2) + 'cqw'; };
  while (fits() && size < max) set(Math.min(max, size + 0.2));
  while (!fits() && size > min) set(Math.max(min, size - 0.2));
  if (!fits()) _liveScroll(text);
}

function _liveUnscroll(el) {
  el.classList.remove('bf-live-scrolls');
  el.querySelector(':scope > .bf-live-thumb')?.remove();
  const was = el.querySelector(':scope > .bf-live-scroll');
  if (was) was.replaceWith(...was.childNodes);
}

/* A finger or the wheel moves the words; the bar beside them, which says that there are more, is always shown (a phone's own is not) and can be pulled. */
function _liveScroll(el) {
  const words = document.createElement('div'), bar = document.createElement('i');
  words.className = 'bf-live-scroll';
  words.tabIndex = -1;                      // (the arrow keys go from card to card: ui-keys.js)
  words.append(...el.childNodes);
  bar.className = 'bf-live-thumb';
  el.append(words, bar);
  el.classList.add('bf-live-scrolls');
  const place = () => {
    const room = words.clientHeight, all = words.scrollHeight, high = Math.max(room * .14, room * room / all);
    bar.style.height = high + 'px';
    bar.style.top = words.offsetTop + (room - high) * Math.min(1, words.scrollTop / Math.max(1, all - room)) + 'px';
  };
  words.addEventListener('scroll', place, { passive: true });
  bar.addEventListener('click', (e) => e.stopPropagation());
  bar.addEventListener('pointerdown', (e) => {
    e.stopPropagation();                    // (it is not the card that is picked up)
    e.preventDefault();
    const from = words.scrollTop, r = words.getBoundingClientRect(), turned = !!el.closest('.bf-card-tapped');
    const by = (words.scrollHeight - words.clientHeight) / ((turned ? r.width : r.height) * (1 - bar.offsetHeight / words.clientHeight));
    bar.setPointerCapture(e.pointerId);
    bar.onpointermove = (ev) => { words.scrollTop = from + (turned ? e.clientX - ev.clientX : ev.clientY - e.clientY) * by; };
    bar.onpointerup = bar.onpointercancel = () => { bar.onpointermove = null; };
  });
  place();
}

/* Called after the battlefield is drawn: every card's patches get the card's own image with the print
   erased, at once when the image has been read before, else when its reading is done. */
function applyLiveBackgrounds() {
  // What an image was read as: null where it can't be, undefined while it is still to be read
  const readAs = (job) => {
    const hit = _liveBg.get(job.key);
    if (hit) return hit.done ? hit.result : undefined;
    _liveBg.set(job.key, { done: false });
    _liveBgQueue.push(job);
  };
  const glassOf = (box) => (box.dataset.src ? readAs({ key: box.dataset.src + '|glass' + (box.dataset.frame === 'glass' ? box.dataset.page : ''), src: box.dataset.src, frame: 'glass', page: box.dataset.frame === 'glass' ? box.dataset.page : '' }) : null);
  document.querySelectorAll('.bf-card:not(.bf-drag-ghost) .bf-live').forEach(box => {
    const D = box.dataset, width = box.parentElement.clientWidth;
    if (!width) return;
    // (Not again where neither the words nor the card's width changed since: drawInto keeps what is there.)
    const once = (said, fn) => { if (box._fitted !== said) { box._fitted = said; fn(); } };
    if (D.frame === 'glass') {
      const beside = box.previousElementSibling;
      if (beside?.matches('.bf-live-try:not(.bf-live-failed)')) return;
      const g = glassOf(box);
      once(width + (g ? 'read' : ''), () => _glassApply(box, g));
      return;
    }
    const hasPt = D.pt === '1', hasText = D.text === '1', ind = D.ind === '1', page = D.page || '', cost = D.cost ? +D.cost : -1;
    const res = readAs({ key: D.src + '|' + D.frame + (hasPt ? 1 : 0) + (hasText ? 1 : 0) + (ind ? 1 : 0) + page + '|' + cost, src: D.src, frame: D.frame, hasPt, hasText, ind, page, cost, line: D.line || '' });
    if (res === undefined) return;
    // A frame that is tried fails when a part with new words is not found: the glass beside it then shows.
    const missing = (k, sel) => !!box.querySelector(sel) && !(res && (res[k] || (k === 'text' && res.texts)));
    if (box.matches('.bf-live-try') && (!res || missing('type', '.bf-live-type') || missing('text', '.bf-live-text') || missing('pt', '.bf-live-pt:not(.bf-live-drawn)') || missing('barTop', '.bf-live-gain'))) {
      box.classList.add('bf-live-failed');
      return;
    }
    box.classList.add('bf-live-ok');
    const gain = box.querySelector('.bf-live-gain'), g = gain ? glassOf(box) : null;
    once(width + (g ? 'read' : ''), () => { if (res) _liveBgApply(box, res); else box.querySelectorAll('.bf-live-name').forEach(n => n.classList.add('bf-live-drawn')); if (gain) _glassApply(box, g); });
  });
  // (Reading an image holds the page up for a moment: only once the cards themselves are on the screen.)
  if (_liveBgQueue.length) setTimeout(_liveBgPump, 80);
}
/* [END: LIVE-BG] */
