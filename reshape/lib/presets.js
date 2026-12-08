// One-click presets. They work offline and need no setup.
// Each returns plain CSS; the side panel still runs it through the CSS guard.

const MEDIA = 'img, picture, video, canvas, iframe, embed, object, svg image, [style*="background-image"]';

// Hide every element that is not the target, inside it, or one of its ancestors.
// - body:has(...) makes the rule do nothing on pages where the target is missing
//   (other pages of the same site, a single-page app after navigation); without it
//   every element would be hidden and the page would go blank.
// - :is() makes the selector match against the whole document; inside :has() a bare
//   complex selector would be read relative to each ancestor and hide the main column.
const keepOnly = (sel) =>
  `body:has(:is(${sel})) :not(:has(:is(${sel}))):not(:is(${sel})):not(:is(${sel}) *) { display: none; }`;

// Ads, banners that send you to other sites, and "around the web" clickbait widgets.
// Rules of thumb so normal content survives:
// - Everything is scoped under `body ` so a site that puts class="ads" on <body> is not blanked.
// - Class names are matched as whole words ([class~=...]); substrings like [class*="ad-"]
//   would also hit "load-more", "head-container", "thread-list"...
// - Substring matches are only used for names that are unmistakable (taboola, outbrain, doubleclick).
// - Inline sponsored text links are left alone (hiding them would cut sentences); only
//   sponsored links that wrap an image, i.e. banners, are hidden.
const AD_GROUPS = [
  // Ad network slots and iframes
  `ins.adsbygoogle, .adsbygoogle, [id^="google_ads_iframe"], [id^="div-gpt-ad"], [data-google-query-id],
   [data-ad-client], [data-ad-slot], [data-ad-unit], [data-adunit], [data-ad-placement],
   iframe[src*="doubleclick.net"], iframe[src*="googlesyndication.com"], iframe[src*="googleadservices.com"],
   iframe[src*="amazon-adsystem.com"], iframe[src*="adnxs.com"], iframe[src*="criteo."], iframe[src*="adservice."],
   iframe[id^="google_ads"], iframe[name^="google_ads"],
   amp-ad, amp-embed, amp-sticky-ad`,
  // Banners that link out through ad click trackers
  `a[href*="doubleclick.net"], a[href*="googleadservices.com"], a[href*="/aclk?"], a[href*="/pagead/"],
   a[href*="adclick."], a[href*="/adclick"], a[href*="clickserve."], a[href*="adserver."],
   a[rel~="sponsored"]:has(img, picture, video, iframe)`,
  // "Around the web" / "You may like" clickbait widgets
  `[id*="taboola" i], [class*="taboola" i], .trc_related_container, .trc_rbox_container,
   [id*="outbrain" i], [class*="outbrain" i], [data-widget-id].OUTBRAIN,
   [id*="revcontent" i], [class*="revcontent" i], [id^="rcjsload"],
   [id*="zergnet" i], [class*="zergnet" i], [id^="mgid"], [class*="mgid_" i], [data-type="_mgwidget"],
   iframe[src*="taboola.com"], iframe[src*="outbrain.com"], iframe[src*="revcontent.com"]`,
  // Common ad containers, matched by whole class / id / label
  `[class~="ad"], [class~="ads"], [class~="advert"], [class~="adverts"], [class~="advertisement"],
   [class~="ad-banner"], [class~="banner-ad"], [class~="ad-container"], [class~="ad-wrapper"],
   [class~="ad-slot"], [class~="ad-unit"], [class~="ad-box"], [class~="adbox"], [class~="adslot"],
   [class~="sticky-ad"], [class~="ad-sticky"], [class~="adhesion"], [class~="sponsored-content"],
   [class~="native-ad"], [class~="promoted-content"],
   [id="ad"], [id="ads"], [id="advert"], [id="advertisement"], [id^="ad-slot"], [id^="adslot"],
   [id^="ad_container"], [id^="ad-container"],
   [aria-label="Advertisement" i], [aria-label="Advertisements" i], [data-testid="ad" i]`,
];

export const PRESETS = {
  ads: {
    label: 'Hide ads',
    needsSelection: false,
    once: true,
    name: () => 'Hide ads',
    css: () => AD_GROUPS.map((g) => `body :is(${g.replace(/\s+/g, ' ')}) { display: none; }`).join('\n'),
  },
  hide: {
    label: 'Hide',
    needsSelection: true,
    usesTarget: true,
    name: (sel) => `Hide ${sel}`,
    css: (sel) => `${sel} { display: none; }`,
  },
  focus: {
    label: 'Focus mode',
    needsSelection: false,
    usesTarget: true,
    findsMainColumn: true, // without a pick, the panel finds the main column
    name: () => 'Focus mode',
    css: keepOnly,
  },
  reading: {
    label: 'Reading mode',
    needsSelection: false,
    usesTarget: true,
    findsMainColumn: true,
    name: () => 'Reading mode',
    // Focus mode, plus: the column's ancestors lose their side-by-side layout so the text
    // sits in one centred column about 70 characters wide, in a larger serif font with
    // more space between lines. Colours are left alone, so it works with any theme.
    css: (sel) => [
      keepOnly(sel),
      `body:has(:is(${sel})) :has(:is(${sel})) { display: block; position: static; float: none; width: auto; max-width: none; min-width: 0; margin: 0; padding: 0; transform: none; }`,
      `body:has(:is(${sel})) { margin: 0; }`,
      `:is(${sel}) { display: block; position: static; float: none; box-sizing: border-box; width: auto; max-width: 70ch; min-width: 0; margin: 0 auto; padding: 32px 20px 64px; font-family: Georgia, "Iowan Old Style", "Times New Roman", serif; font-size: 20px; line-height: 1.7; }`,
      `:is(${sel}) :is(p, li, dd, blockquote, figcaption, td, th) { font-family: inherit; font-size: inherit; line-height: inherit; }`,
      `:is(${sel}) :is(h1, h2, h3, h4) { font-family: inherit; line-height: 1.25; }`,
      `:is(${sel}) :is(img, video, picture, figure, iframe, table, pre) { max-width: 100%; height: auto; }`,
      `:is(${sel}) pre { white-space: pre-wrap; }`,
    ].join('\n'),
  },
  dark: {
    label: 'Dark mode',
    theme: true, // colour themes: only one at a time (they would undo or replace each other)
    needsSelection: false,
    once: true, // applying it twice does nothing new, so the button is off while it is on
    name: () => 'Dark mode',
    // Invert the page, then invert photos and video back so they look normal.
    css: () => `html { filter: invert(1) hue-rotate(180deg); background-color: #fff; }\n${MEDIA} { filter: invert(1) hue-rotate(180deg); }`,
  },
  sepia: {
    label: 'Sepia',
    theme: true,
    needsSelection: false,
    once: true,
    name: () => 'Sepia',
    // Warm paper tones, easier on the eyes in the evening. Applies to photos too.
    css: () => 'html { filter: sepia(0.65) saturate(1.1) brightness(0.96); }',
  },
  grayscale: {
    label: 'Grayscale',
    theme: true,
    needsSelection: false,
    once: true,
    name: () => 'Grayscale',
    // No colour at all: makes colourful feeds and badges less attention-grabbing.
    css: () => 'html { filter: grayscale(1); }',
  },
  move: {
    label: 'Move / resize',
    needsSelection: true,
    usesTarget: true,
    interactive: true, // the panel starts drag mode on the page; css() runs after each drop
    name: (sel, b = {}) => `${b.width || b.height ? 'Move and resize' : 'Move'} ${sel}`,
    // translate moves the element without changing the layout around it. Width and height
    // are only set once the element was resized; then limits from the site are lifted so
    // the size sticks, and content that no longer fits scrolls.
    css: (sel, { dx = 0, dy = 0, width = 0, height = 0, inline = false } = {}) => {
      const px = (n) => `${Math.round(n)}px`;
      const decl = [`translate: ${px(dx)} ${px(dy)}`];
      if (width) decl.push(`width: ${px(width)}`, 'min-width: 0', 'max-width: none');
      if (height) decl.push(`height: ${px(height)}`, 'min-height: 0', 'max-height: none', 'overflow: auto');
      if (width || height) decl.push('box-sizing: border-box', 'flex: none');
      if ((width || height) && inline) decl.push('display: inline-block');
      return `${sel} { ${decl.join('; ')}; }`;
    },
  },
  larger: {
    label: 'Larger text',
    needsSelection: false,
    once: true,
    usesTarget: true, // the pick, if there is one; else the whole page
    name: (sel) => (sel ? `Larger text in ${sel}` : 'Larger text'),
    css: (sel) => (sel ? `${sel} { zoom: 1.2; }` : 'body { zoom: 1.15; }'),
  },
};
