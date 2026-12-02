/*
 * Functions in this file run inside the browser via page.evaluate().
 * They must be fully self-contained: no imports, no references to module scope.
 */

/**
 * Collects @media conditions from every same-origin stylesheet (CSSOM) and
 * reports the hrefs of stylesheets whose rules are not readable (cross-origin),
 * so the caller can parse those from the network response text instead.
 */
export function collectMediaFromCssom() {
  const conditions = [];
  const unreadable = [];
  const walk = (rules) => {
    [...rules].forEach((rule) => {
      if (rule.type === CSSRule.MEDIA_RULE) {
        conditions.push(rule.conditionText || rule.media.mediaText);
      }
      if (rule.type === CSSRule.IMPORT_RULE && rule.styleSheet) {
        try {
          walk(rule.styleSheet.cssRules);
        } catch (e) {
          unreadable.push(rule.styleSheet.href);
        }
      }
      if (rule.cssRules && rule.type !== CSSRule.MEDIA_RULE) walk(rule.cssRules);
      if (rule.type === CSSRule.MEDIA_RULE) walk(rule.cssRules);
    });
  };
  const sheets = [...document.styleSheets, ...(document.adoptedStyleSheets || [])];
  sheets.forEach((sheet) => {
    try {
      if (sheet.media && sheet.media.mediaText && sheet.media.mediaText !== 'all') {
        conditions.push(sheet.media.mediaText);
      }
      walk(sheet.cssRules);
    } catch (e) {
      if (sheet.href) unreadable.push(sheet.href);
    }
  });
  return { conditions, unreadable, sheetCount: sheets.length };
}

/**
 * Scrolls through the page so lazy-loaded sections, images and blocks render.
 */
export async function autoScroll({ maxHeight }) {
  const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
  let y = 0;
  for (let i = 0; i < 80; i += 1) {
    const limit = Math.min(document.documentElement.scrollHeight, maxHeight);
    if (y >= limit) break;
    y += step;
    window.scrollTo(0, y);
    // eslint-disable-next-line no-await-in-loop
    await sleep(120);
  }
  window.scrollTo(0, 0);
  await sleep(400);
}

/**
 * Extracts a structural/style fingerprint of the rendered page.
 */
export function extractPage({ hideSelectors = [], maxElements = 3000 }) {
  const doc = document.documentElement;
  const vw = doc.clientWidth;
  const sx = window.scrollX;
  const sy = window.scrollY;

  hideSelectors.forEach((sel) => {
    try {
      document.querySelectorAll(sel).forEach((el) => el.style.setProperty('display', 'none', 'important'));
    } catch (e) { /* invalid selector */ }
  });

  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const px = (v) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  };
  const isTransparent = (c) => !c || c === 'transparent' || /rgba\(.*,\s*0\)$/.test(c);
  // does this font draw lowercase letters as capitals (an all-caps display face, or
  // small-caps)? Then the text shows in capitals whatever its text-transform says.
  const capsCache = new Map();
  const ctx2d = document.createElement('canvas').getContext('2d');
  const capsFont = (ts) => {
    if (/small-caps|all-small-caps|petite-caps|unicase|titling-caps/.test(ts.fontVariantCaps || '')) return true;
    const key = `${ts.fontStyle} ${ts.fontWeight} ${ts.fontFamily}`;
    if (!capsCache.has(key)) {
      ctx2d.font = `${ts.fontStyle} ${ts.fontWeight} 40px ${ts.fontFamily}`;
      const lower = ctx2d.measureText('abcdefghijklmnopqrstuvwxyz').width;
      const upper = ctx2d.measureText('ABCDEFGHIJKLMNOPQRSTUVWXYZ').width;
      capsCache.set(key, upper > 0 && Math.abs(lower - upper) / upper < 0.02);
    }
    return capsCache.get(key);
  };

  const SEMANTIC = {
    H1: 'heading',
    H2: 'heading',
    H3: 'heading',
    H4: 'heading',
    H5: 'heading',
    H6: 'heading',
    A: 'action',
    BUTTON: 'action',
    P: 'text',
    LI: 'text',
    BLOCKQUOTE: 'text',
    FIGCAPTION: 'text',
    TD: 'text',
    TH: 'text',
    DT: 'text',
    DD: 'text',
    LABEL: 'text',
    SUMMARY: 'text',
  };
  const kindOf = (el) => {
    const role = el.getAttribute('role');
    if (role === 'heading') return 'heading';
    if (role === 'button') return 'action';
    return SEMANTIC[el.tagName];
  };

  // third-party embeds: rendered by a provider script into an iframe, with a plain
  // fallback (e.g. blockquote.twitter-tweet) until then
  const EMBEDS = [
    ['Twitter', 'iframe[src*="platform.twitter.com"], iframe[id^="twitter-widget"]', 'blockquote.twitter-tweet:not(.twitter-tweet-rendered), .twitter-timeline:not(iframe)'],
    ['Instagram', 'iframe[src*="instagram.com"]', 'blockquote.instagram-media:not(.instagram-media-rendered)'],
    ['TikTok', 'iframe[src*="tiktok.com"]', 'blockquote.tiktok-embed'],
    ['Facebook', 'iframe[src*="facebook.com"]', '.fb-post:not([fb-xfbml-state="rendered"]), .fb-video:not([fb-xfbml-state="rendered"])'],
    ['YouTube', 'iframe[src*="youtube.com"], iframe[src*="youtube-nocookie.com"]', 'lite-youtube, .embed-youtube:not(:has(iframe))'],
    ['Vimeo', 'iframe[src*="vimeo.com"]', '.embed-vimeo:not(:has(iframe))'],
    ['Spotify', 'iframe[src*="spotify.com"]', ''],
    ['Google Maps', 'iframe[src*="google.com/maps"], iframe[src*="maps.google"]', ''],
    ['LinkedIn', 'iframe[src*="linkedin.com"]', ''],
  ];
  const embedOf = (el) => {
    const hit = EMBEDS.find(([, rendered, fallback]) => el.closest(rendered) || (fallback && el.closest(fallback)));
    return hit ? hit[0] : null;
  };

  const regionOf = (el) => {
    if (el.closest('header, [role=banner]')) return 'header';
    if (el.closest('footer, [role=contentinfo]')) return 'footer';
    return 'main';
  };

  const blockOf = (el) => {
    const block = el.closest('.block[data-block-name]');
    if (block) return block.dataset.blockName;
    return null;
  };

  const GENERIC = /^(block|section|default-content-wrapper|button-container|appear|visible|active|is-|js-|ng-|css-|sc-|jsx-)/;
  const goodClass = (el) => [...el.classList].find((c) => !GENERIC.test(c) && !/\d{3,}|[A-Z0-9]{6,}|__/.test(c) && c.length < 40);
  const part = (el) => {
    const c = goodClass(el);
    const tag = el.tagName.toLowerCase();
    if (!c) return tag;
    return ['div', 'span'].includes(tag) ? `.${CSS.escape(c)}` : `${tag}.${CSS.escape(c)}`;
  };

  // Pretty, author-friendly selector used in recommended CSS.
  const selectorOf = (el) => {
    const block = el.closest('.block[data-block-name]');
    const parts = [];
    let cur = el;
    let root;
    let stop = null;
    if (block) {
      root = `.${CSS.escape(block.dataset.blockName)}`;
      if (el === block) return root;
      stop = block;
    } else {
      const section = el.closest('main > .section, main > div');
      const wrapper = el.closest('.default-content-wrapper');
      if (section && wrapper) {
        const extra = [...section.classList].filter((c) => c !== 'section' && !GENERIC.test(c));
        root = `main ${extra.length ? `.section.${extra.map((c) => CSS.escape(c)).join('.')} ` : ''}.default-content-wrapper`;
        if (el === wrapper) return root;
        stop = wrapper;
      }
    }
    while (cur && cur !== stop && cur !== document.body && parts.length < 3) {
      parts.unshift(part(cur));
      cur = cur.parentElement;
    }
    if (!root) {
      // non-EDS page: anchor on the nearest ancestor with an id or a good class
      while (cur && cur !== document.body && !root) {
        if (cur.id && !/\d{3,}/.test(cur.id)) root = `#${CSS.escape(cur.id)}`;
        else if (['MAIN', 'HEADER', 'FOOTER', 'NAV'].includes(cur.tagName)) root = cur.tagName.toLowerCase();
        cur = cur.parentElement;
      }
    }
    // collapse to at most root + last two parts
    const tail = parts.slice(-2);
    return [root, ...tail].filter(Boolean).join(' ');
  };

  const pathOf = (el) => {
    const segs = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== doc) {
      let i = 1;
      let sib = cur.previousElementSibling;
      while (sib) {
        if (sib.tagName === cur.tagName) i += 1;
        sib = sib.previousElementSibling;
      }
      segs.unshift(`${cur.tagName.toLowerCase()}:${i}`);
      cur = cur.parentElement;
    }
    return segs.join('/');
  };

  // translate offsets from transforms (scroll-reveal, marquees) are removed so the
  // measured position is the layout position, independent of animation state
  const translateCache = new Map();
  const translateOf = (el) => {
    if (!el || el === document.body || el.nodeType !== 1) return { tx: 0, ty: 0 };
    if (translateCache.has(el)) return translateCache.get(el);
    const parent = translateOf(el.parentElement);
    const cs = getComputedStyle(el);
    let { tx, ty } = parent;
    // only an element still waiting for its scroll-reveal (faded out) is shifted on purpose;
    // a visible element's transform is layout (e.g. left: 50% + translateX(-50%) centring)
    const revealing = parseFloat(cs.opacity) < 0.99;
    if (revealing && cs.transform && cs.transform !== 'none') {
      try {
        const m = new DOMMatrixReadOnly(cs.transform);
        tx += m.m41;
        ty += m.m42;
      } catch (e) { /* unsupported matrix */ }
    }
    if (revealing && cs.translate && cs.translate !== 'none') {
      const [x = '0', y = '0'] = cs.translate.split(/\s+/);
      tx += parseFloat(x) || 0;
      ty += parseFloat(y) || 0;
    }
    const out = { tx, ty };
    translateCache.set(el, out);
    return out;
  };

  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    const { tx, ty } = translateOf(el);
    return {
      x: Math.round(r.left + sx - tx),
      y: Math.round(r.top + sy - ty),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  };

  const isVisible = (el, r) => {
    if (r.w < 2 || r.h < 2) return false; // 1px frames/pixels (trackers, unplaced widgets) are not visible content
    // opacity is ignored on purpose: scroll-reveal animations leave content at opacity 0
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true })) return false;
    if (r.x + r.w <= 0 || r.x >= vw + sx) return false; // off-canvas
    return true;
  };

  const effectiveBg = (el) => {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const cs = getComputedStyle(cur);
      if (!isTransparent(cs.backgroundColor)) return { color: cs.backgroundColor, el: cur };
      if (cs.backgroundImage && cs.backgroundImage !== 'none' && cur !== el) return { color: 'image', el: cur };
      cur = cur.parentElement;
    }
    return { color: 'rgb(255, 255, 255)', el: document.body };
  };

  const ancestorsOf = (el) => {
    const list = [];
    let cur = el.parentElement;
    while (cur && cur !== document.body && list.length < 6) {
      const cs = getComputedStyle(cur);
      list.push({
        p: pathOf(cur), s: selectorOf(cur), d: cs.display, fd: cs.flexDirection, pt: px(cs.paddingTop), pb: px(cs.paddingBottom), b: blockOf(cur),
      });
      cur = cur.parentElement;
    }
    return list;
  };

  // The element the text is drawn with. Text inside <strong>, <em>, <span> or a link takes
  // its colour and font from that inline element, not from the paragraph that owns it:
  // <p class="quote-text"><strong>…</strong></p> can be white on the <p> and lime on screen.
  // Returns the inline element holding most of the text (≥ 60%), else the element itself.
  const isInline = (e) => ['inline', 'contents'].includes(getComputedStyle(e).display);
  const drawnBy = (el) => {
    const counts = new Map();
    let total = 0;
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const len = n.nodeValue.trim().length;
      const p = n.parentElement;
      // eslint-disable-next-line no-continue
      if (!len || !p || !p.getClientRects().length) continue;
      // only text this element owns: nested blocks are compared as their own elements
      let cur = p;
      while (cur !== el && isInline(cur)) cur = cur.parentElement;
      if (cur === el) {
        total += len;
        counts.set(p, (counts.get(p) || 0) + len);
      }
    }
    let best = el;
    let most = 0;
    counts.forEach((len, p) => { if (len > most) { most = len; best = p; } });
    return total && most >= total * 0.6 ? best : el;
  };
  // the colour on screen: -webkit-text-fill-color wins over color unless it is transparent
  // (gradient text drawn with background-clip)
  const inkOf = (ts) => (ts.webkitTextFillColor && !isTransparent(ts.webkitTextFillColor) ? ts.webkitTextFillColor : ts.color);

  // ---- pick candidate elements ----
  const owners = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue.trim().length > 1) {
      let el = node.parentElement;
      if (el && !['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION'].includes(el.tagName)) {
        while (el && el !== document.body && !kindOf(el)) {
          const d = getComputedStyle(el).display;
          if (d !== 'inline' && d !== 'contents') break;
          el = el.parentElement;
        }
        if (el && el !== document.body) owners.add(el);
      }
    }
    node = walker.nextNode();
  }
  // a label wrapped in its own block inside a button (<a><span><span>Learn More</span></span></a>)
  // is that button: the button's box is what is drawn and compared, with the label's text styles
  const labelOfAction = new Map(); // button -> the element its label is drawn with
  [...owners].forEach((el) => {
    if (kindOf(el)) return; // headings/paragraphs inside a link stay what they are
    const act = el.parentElement && el.parentElement.closest('a[href], button, [role="button"]');
    if (act && act !== document.body && norm(act.innerText) === norm(el.innerText)) {
      owners.delete(el);
      owners.add(act);
      labelOfAction.set(act, el);
    }
  });
  // actions without text (icon links/buttons)
  document.querySelectorAll('a[aria-label], button[aria-label], a:has(img), a:has(svg), button:has(svg)').forEach((el) => owners.add(el));
  // images, media, form controls, large background images
  const media = [...document.querySelectorAll('img, svg, video, iframe, input:not([type=hidden]), select, textarea')]
    .filter((el) => !(el.tagName === 'svg' && el.parentElement.closest('svg')));
  media.forEach((el) => owners.add(el));
  // a container picked up only for its background image is that image: its text belongs
  // to the headings/paragraphs inside it, which are compared on their own
  const bgOnly = new Set();
  document.querySelectorAll('body *').forEach((el) => {
    if (el.tagName === 'svg' || el.closest('svg')) return;
    const bi = getComputedStyle(el).backgroundImage;
    if (bi && bi.includes('url(')) {
      const r = el.getBoundingClientRect();
      if (r.width >= 120 && r.height >= 80 && !owners.has(el)) { owners.add(el); bgOnly.add(el); }
    }
  });

  const elements = [];
  let index = 0;
  [...owners].forEach((el) => {
    if (elements.length >= maxElements) return;
    const tag = el.tagName.toLowerCase();
    const cs = getComputedStyle(el);
    const r = rectOf(el);
    const visible = isVisible(el, r);
    let kind = kindOf(el) || 'text';
    const isMedia = ['img', 'svg', 'video', 'iframe'].includes(tag) || bgOnly.has(el)
      || (!kindOf(el) && cs.backgroundImage.includes('url(') && !norm(el.innerText));
    if (isMedia) kind = 'image';
    if (['input', 'select', 'textarea'].includes(tag)) kind = 'control';
    if (kind === 'image' && tag === 'svg' && r.w < 24 && r.h < 24) return; // tiny icons
    if (!visible && kind === 'image') return;

    let text = bgOnly.has(el) ? '' : norm(el.innerText || el.textContent);
    const labelOnly = !text; // no visible text: the label below comes from aria-label/alt/title (icons)
    if (!text) text = norm(el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('placeholder'));
    if (kind !== 'image' && kind !== 'control' && !text && kind !== 'action') return;

    // text styles from the element the text is drawn with; box styles stay on el
    const drawn = kind === 'image' || kind === 'control' ? el : drawnBy(labelOfAction.get(el) || el);
    const ts = drawn === el ? cs : getComputedStyle(drawn);
    const fs = px(ts.fontSize);
    const lh = cs.lineHeight === 'normal' ? Math.round(px(cs.fontSize) * 1.2 * 100) / 100 : px(cs.lineHeight);
    const bg = effectiveBg(el);
    const rec = {
      i: index,
      kind,
      tag,
      text: text.slice(0, 1000), // long enough to find a paragraph inside a quote or card
      labelOnly,
      visible,
      rect: r,
      path: pathOf(el),
      selector: selectorOf(el),
      block: blockOf(el),
      region: regionOf(el),
      // a quote that links to a tweet/video is that post, even without embed markup
      embed: embedOf(el) || (el.closest('blockquote') && postIdOf(el.closest('blockquote')) ? 'post' : null), // eslint-disable-line no-use-before-define
      fixed: (() => {
        let cur = el;
        while (cur && cur !== document.body) {
          const p = getComputedStyle(cur).position;
          if (p === 'fixed' || p === 'sticky') return true;
          cur = cur.parentElement;
        }
        return false;
      })(),
      s: {
        fontFamily: (ts.fontFamily.split(',')[0] || '').replace(/["']/g, '').trim(),
        fontStack: ts.fontFamily,
        fontSize: fs,
        fontWeight: parseInt(ts.fontWeight, 10) || 400,
        // may the browser fake a bold when the font has no bold face? ('none' = no)
        synthWeight: ts.fontSynthesisWeight || (/weight/.test(ts.fontSynthesis || 'weight') ? 'auto' : 'none'),
        fontStyle: ts.fontStyle,
        lineHeight: lh,
        letterSpacing: ts.letterSpacing === 'normal' ? 0 : px(ts.letterSpacing),
        textTransform: ts.textTransform,
        capsFont: kind !== 'image' && kind !== 'control' ? capsFont(ts) : false,
        textAlign: cs.textAlign,
        textDecoration: ts.textDecorationLine,
        color: inkOf(ts),
        // where a text colour or font fix has to go when an inline element draws the text
        drawnSelector: drawn === el ? null : selectorOf(drawn),
        bg: bg.color,
        bgSelector: bg.el === document.body ? 'body' : selectorOf(bg.el),
        bgPath: pathOf(bg.el),
        ownBg: isTransparent(cs.backgroundColor) ? null : cs.backgroundColor,
        pt: px(cs.paddingTop),
        pr: px(cs.paddingRight),
        pb: px(cs.paddingBottom),
        pl: px(cs.paddingLeft),
        mt: px(cs.marginTop),
        mb: px(cs.marginBottom),
        radius: px(cs.borderTopLeftRadius),
        borderW: px(cs.borderTopWidth),
        borderC: cs.borderTopColor,
        borderS: cs.borderTopStyle,
        display: cs.display,
        objectFit: cs.objectFit,
      },
    };
    if (kind === 'heading') rec.level = tag.match(/^h\d$/) ? parseInt(tag[1], 10) : parseInt(el.getAttribute('aria-level') || '2', 10);
    if (kind === 'action' && el.href) rec.href = el.getAttribute('href');
    if (tag === 'img') {
      rec.src = el.currentSrc || el.src;
      rec.alt = el.alt || '';
      rec.natural = { w: el.naturalWidth, h: el.naturalHeight };
      rec.broken = el.complete && el.naturalWidth === 0 && !!rec.src;
    }
    if (kind === 'image') {
      // content width of the nearest block-level ancestor: tells whether the image just fills it
      let p = el.parentElement;
      while (p && p !== document.body && ['inline', 'contents'].includes(getComputedStyle(p).display)) p = p.parentElement;
      const pcs = getComputedStyle(p);
      rec.pw = Math.round(p.clientWidth - px(pcs.paddingLeft) - px(pcs.paddingRight));
    }
    if (kind === 'image' && tag !== 'img') {
      const [, src] = cs.backgroundImage.match(/url\(["']?([^"')]+)/) || [];
      if (src) rec.src = src;
      rec.alt = el.getAttribute('aria-label') || '';
    }
    if (kind === 'image') {
      const owner = el.closest('a, button');
      rec.label = norm(rec.alt || (owner && (owner.getAttribute('aria-label') || owner.getAttribute('title') || owner.innerText)) || '').slice(0, 120);
    }
    if (visible) rec.anc = ancestorsOf(el);
    // bold/italic words inside the text ("Age:" in "Age: 18+"): styled on their own, so
    // they are compared on their own
    if (visible && kind !== 'image' && kind !== 'control') {
      const runs = [];
      el.querySelectorAll('b, strong, em, i, span, a, mark').forEach((x) => {
        if (runs.length >= 6 || x === drawn) return;
        const xs = getComputedStyle(x);
        if (!['inline', 'contents'].includes(xs.display)) return;
        const t = norm(x.innerText || x.textContent);
        if (t.length < 2 || t.length > 120) return;
        const w = parseInt(xs.fontWeight, 10) || 400;
        if (w === (parseInt(ts.fontWeight, 10) || 400) && xs.fontStyle === ts.fontStyle) return;
        const xr = x.getBoundingClientRect();
        if (!xr.width || !xr.height) return;
        runs.push({
          t: t.slice(0, 60),
          w,
          st: xs.fontStyle,
          fam: (xs.fontFamily.split(',')[0] || '').replace(/["']/g, '').trim(),
          synth: xs.fontSynthesisWeight || (/weight/.test(xs.fontSynthesis || 'weight') ? 'auto' : 'none'),
          r: {
            x: Math.round(xr.left + sx), y: Math.round(xr.top + sy), w: Math.round(xr.width), h: Math.round(xr.height),
          },
        });
      });
      if (runs.length) rec.runs = runs;
    }
    // a bullet drawn by CSS (list marker, or a ::before with an icon) on the text or on the
    // item that starts with it: the counterpart of a bullet <img> on the other page
    if (visible && kind !== 'image' && kind !== 'control') {
      const paints = (ps) => ps.content && ps.content !== 'none' && ps.content !== 'normal' && ps.display !== 'none'
        && (ps.backgroundImage !== 'none' || !isTransparent(ps.backgroundColor) || (ps.maskImage && ps.maskImage !== 'none')
          || px(ps.borderTopWidth) > 0 || px(ps.borderLeftWidth) > 0 || /[^\s"']/.test(ps.content.replace(/^["']|["']$/g, '')));
      const er = el.getBoundingClientRect();
      let cur = el;
      for (let k = 0; k < 3 && cur && cur !== document.body; k += 1, cur = cur.parentElement) {
        const cr = cur.getBoundingClientRect();
        if (k && (cr.left > er.left + 1 || Math.abs(cr.top - er.top) > 24)) break;
        const ccs = k ? getComputedStyle(cur) : cs;
        if ((ccs.display === 'list-item' && (ccs.listStyleType !== 'none' || ccs.listStyleImage !== 'none'))
          || paints(getComputedStyle(cur, '::before'))
          // an icon as the item's own background, in the room its left padding leaves
          || (ccs.backgroundImage.includes('url(') && px(ccs.paddingLeft) >= 12 && cr.height < 200)) { rec.marker = true; break; }
      }
    }
    if (visible && kind !== 'image') rec.lines = lh ? Math.max(1, Math.round((r.h - rec.s.pt - rec.s.pb) / lh)) : 1;
    // where the text is drawn (its glyph boxes), whatever the box's padding or line-height:
    // spacing is judged on this, so a taller box around text that sits in the same place
    // is not reported as a gap difference
    if (visible && kind !== 'image' && kind !== 'control') {
      try {
        // text nodes only: a caption box that also holds its image is drawn where the caption is
        const range = document.createRange();
        const rects = [];
        const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let t = tw.nextNode(); t; t = tw.nextNode()) {
          if (t.nodeValue.trim()) {
            range.selectNodeContents(t);
            rects.push(...[...range.getClientRects()].filter((q) => q.width > 0 && q.height > 0));
          }
        }
        if (rects.length) {
          const { tx, ty } = translateOf(el);
          const top = Math.min(...rects.map((q) => q.top));
          const bottom = Math.max(...rects.map((q) => q.bottom));
          const left = Math.min(...rects.map((q) => q.left));
          const right = Math.max(...rects.map((q) => q.right));
          rec.ink = {
            y: Math.round(top + sy - ty), h: Math.round(bottom - top), x: Math.round(left + sx - tx), w: Math.round(right - left),
          };
          // lines actually drawn: distinct line tops (fragments of one line share a top)
          const tops = [...new Set(rects.map((q) => Math.round(q.top)))].sort((a, b) => a - b);
          rec.inkLines = tops.filter((t, k) => !k || t - tops[k - 1] > Math.max(4, fs * 0.5)).length;
        }
      } catch (e) { /* no text range */ }
    }
    elements.push(rec);
    index += 1;
  });

  // ---- embeds, in document order: rendered (iframe) or still the fallback ----
  const embeds = [];
  EMBEDS.forEach(([provider, rendered, fallback]) => {
    const nodes = [
      ...[...document.querySelectorAll(rendered)].map((el) => ({ el, rendered: true })),
      ...(fallback ? [...document.querySelectorAll(fallback)].map((el) => ({ el, rendered: false })) : []),
    ];
    nodes.forEach(({ el, rendered: isRendered }) => {
      const r = rectOf(el);
      if (!isVisible(el, r)) return;
      // a fallback that already contains the rendered iframe counts once, as rendered
      if (!isRendered && el.querySelector('iframe')) return;
      embeds.push({
        provider,
        rendered: isRendered,
        id: postIdOf(el), // eslint-disable-line no-use-before-define
        text: isRendered ? '' : norm(el.innerText).slice(0, 400),
        rect: r,
        selector: selectorOf(el),
        block: blockOf(el),
        region: regionOf(el),
      });
    });
  });
  embeds.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);

  // Plain links to embeddable posts outside any embed. Migration usually keeps a tweet
  // or video as ordinary content (quote + link) without the provider's embed markup.
  const embedLinks = [];
  document.querySelectorAll('a[href]').forEach((a) => {
    if (embedOf(a)) return;
    const hit = postIdOf(a); // eslint-disable-line no-use-before-define
    if (!hit) return;
    const container = a.closest('blockquote, figure, p, li, div') || a;
    const r = rectOf(container);
    if (!isVisible(a, rectOf(a))) return;
    embedLinks.push({
      provider: hit.split(':')[0], id: hit, rect: r, selector: selectorOf(container), block: blockOf(a),
    });
  });

  /** "Twitter:1398…" / "YouTube:dQw4w9WgXcQ" / "Instagram:CPx…" from an embed or link. */
  function postIdOf(el) {
    const urls = [
      el.getAttribute?.('src'), el.getAttribute?.('href'), el.getAttribute?.('data-tweet-id') && `twitter.com/i/status/${el.getAttribute('data-tweet-id')}`,
      el.getAttribute?.('data-instgrm-permalink'), el.getAttribute?.('videoid') && `youtu.be/${el.getAttribute('videoid')}`,
      ...[...(el.querySelectorAll?.('a[href]') || [])].map((x) => x.getAttribute('href')),
    ].filter(Boolean);
    const patterns = [
      ['Twitter', /(?:twitter\.com|x\.com)\/[^/?#]+\/status(?:es)?\/(\d+)|platform\.twitter\.com\/embed\/[^?#]*\?(?:[^#]*&)?id=(\d+)/],
      ['YouTube', /(?:youtube(?:-nocookie)?\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/],
      ['Instagram', /instagram\.com\/(?:p|reel|tv)\/([\w-]+)/],
      ['TikTok', /tiktok\.com\/@[^/]+\/video\/(\d+)|tiktok\.com\/embed\/(?:v2\/)?(\d+)/],
      ['Vimeo', /vimeo\.com\/(?:video\/)?(\d+)/],
    ];
    // eslint-disable-next-line no-restricted-syntax
    for (const [provider, re] of patterns) {
      // eslint-disable-next-line no-restricted-syntax
      for (const u of urls) {
        const m = String(u).match(re);
        const id = m && m.slice(1).find(Boolean);
        if (id) return `${provider}:${id}`;
      }
    }
    return null;
  }

  // ---- page level ----
  const offenders = [];
  if (doc.scrollWidth > vw + 1) {
    document.querySelectorAll('body *').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 && r.width > 0 && el.checkVisibility()) {
        // only report the outermost offenders
        const parentR = el.parentElement.getBoundingClientRect();
        if (parentR.right <= vw + 1) offenders.push({ selector: selectorOf(el), block: blockOf(el), right: Math.round(r.right), w: Math.round(r.width), rect: rectOf(el) });
      }
    });
  }

  // design tokens declared on :root (EDS custom properties)
  const tokens = [];
  const names = new Set();
  const collect = (rules) => {
    [...rules].forEach((rule) => {
      if (rule.selectorText && /(^|,)\s*:root\b/.test(rule.selectorText)) {
        [...rule.style].filter((n) => n.startsWith('--')).forEach((n) => names.add(n));
      }
    });
  };
  [...document.styleSheets].forEach((sh) => { try { collect(sh.cssRules); } catch (e) { /* cross-origin */ } });
  const probe = document.createElement('div');
  probe.style.position = 'absolute';
  probe.style.visibility = 'hidden';
  document.body.append(probe);
  names.forEach((n) => {
    const raw = getComputedStyle(doc).getPropertyValue(n).trim();
    if (!raw) return;
    if (CSS.supports('color', raw) && !/^\d/.test(raw)) {
      probe.style.color = raw;
      tokens.push({ name: n, type: 'color', value: getComputedStyle(probe).color });
    } else if (CSS.supports('font-size', raw) && /\d/.test(raw)) {
      probe.style.fontSize = raw;
      tokens.push({ name: n, type: 'length', value: px(getComputedStyle(probe).fontSize) });
    } else if (/[a-z]/i.test(raw) && !raw.includes('(')) {
      tokens.push({ name: n, type: 'font', value: raw.split(',')[0].replace(/["']/g, '').trim() });
    }
  });
  probe.remove();

  // EDS section content container (main > .section > div), used for gutter / max-width fixes
  let container = null;
  const wrap = document.querySelector('main > .section > div');
  if (wrap) {
    const wcs = getComputedStyle(wrap);
    container = {
      pl: px(wcs.paddingLeft), pr: px(wcs.paddingRight), boxSizing: wcs.boxSizing, maxWidth: wcs.maxWidth,
    };
  }

  return {
    container,
    url: window.location.href,
    title: document.title,
    viewport: vw,
    height: doc.scrollHeight,
    scrollWidth: doc.scrollWidth,
    overflow: doc.scrollWidth > vw + 1,
    offenders: offenders.sort((a, b) => b.right - a.right).slice(0, 5),
    fonts: [...document.fonts].map((f) => ({ family: f.family.replace(/["']/g, ''), status: f.status, weight: f.weight })),
    localOnlyFonts: (() => {
      // @font-face rules whose src is only local() (EDS "-fallback" faces): nothing to download
      const out = new Set();
      [...document.styleSheets].forEach((sheet) => {
        let rules = [];
        try { rules = [...sheet.cssRules]; } catch (e) { return; }
        rules.filter((r) => r.type === CSSRule.FONT_FACE_RULE).forEach((r) => {
          const src = r.style.getPropertyValue('src');
          if (src && !/url\(/.test(src)) out.add(r.style.getPropertyValue('font-family').replace(/["']/g, '').trim().toLowerCase());
        });
      });
      return [...out];
    })(),
    isEds: !!document.querySelector('main .section, .block[data-block-name]'),
    embeds,
    embedLinks: embedLinks.slice(0, 50),
    tokens,
    elements,
  };
}
