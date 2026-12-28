/* ui-old-browser.js: says so where the browser is too old to read the site's code, as the page would stay dead without a word (an iPhone before
   iOS 16.4 knows no "(?<=…)" in a regular expression, and reads none of a script that has one). It comes first, and is written the old way itself. */
(function () {
  try {
    new RegExp('(?<=a)b');
    new Function('var a; a?.b; a ??= 1; return a ?? 0;');
  } catch (e) {
    document.body.innerHTML = '<p style="padding:24px;font-size:16px;color:#e8e8f0">This browser is too old for this site.</p>';
  }
})();
