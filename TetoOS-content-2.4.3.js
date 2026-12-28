(() => {
  'use strict';

  // TetoOS 2.4.3 — deliberately avoids replacing DOM elements unnecessarily.
  // No OCR, image recognition, screenshots, or canvas processing.

  const DEFAULTS = {
    enabled: true,
    word: 'Teto',
    font: 'Arial',
    excludedWords: '',
    excludeFont: true,
    excludeWord: true
  };

  const PANEL_ID = 'tetoos-ui-host';
  const FONT_STYLE_ID = 'tetoos-font-style';
  const FONT_OPTIONS = [
    'Arial', 'Arial Black', 'Comic Sans MS', 'Courier New', 'Georgia',
    'Impact', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana',
    'monospace', 'sans-serif', 'serif'
  ];

  let settings = { ...DEFAULTS };
  let observer = null;
  let workQueue = [];
  let scheduled = false;
  let phraseCache = null;
  let phraseCacheSource = null;
  let originalBodyFont = '';
  const generatedTextNodes = new WeakSet();

  const WORD_RE = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;

  function isInsidePanel(node) {
    const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    return !!(el && (el.id === PANEL_ID || el.closest?.('#' + PANEL_ID)));
  }

  function shouldSkipTextNode(node) {
    const parent = node.parentElement;
    if (!parent || isInsidePanel(node)) return true;
    return !!parent.closest(
      'script,style,noscript,textarea,input,select,option,' +
      'video,audio,canvas,iframe,svg,math,[contenteditable="true"],' +
      '[data-tetoos-processed="true"],#movie_player,#player,ytd-player,' +
      'ytmusic-player'
    );
  }

  function getPhrases() {
    const source = String(settings.excludedWords || '');
    if (source !== phraseCacheSource) {
      phraseCacheSource = source;
      phraseCache = source.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
        .sort((a, b) => b.length - a.length);
    }
    return phraseCache || [];
  }

  function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function replaceWords(text) {
    return text.replace(WORD_RE, () => settings.word);
  }

  function appendGeneratedText(fragment, value) {
    if (!value) return;
    const textNode = document.createTextNode(value);
    generatedTextNodes.add(textNode);
    fragment.append(textNode);
  }

  function buildReplacement(original, parent) {
    const phrases = getPhrases();
    const protectWords = settings.excludeWord && phrases.length > 0;
    const protectFont = settings.excludeFont && phrases.length > 0;

    if (!protectWords && !protectFont) {
      return { text: replaceWords(original), fragment: null };
    }

    // Match complete words/phrases only, not arbitrary substrings.
    // This keeps an excluded username from matching part of another name.
    const alternatives = phrases.map(escapeRegex);
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}_])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}_])`,
      'giu'
    );
    const matches = [...original.matchAll(pattern)];
    if (!matches.length) return { text: replaceWords(original), fragment: null };

    // If font exclusions are off, a plain in-place text edit is enough.
    if (!protectFont) {
      let result = '';
      let cursor = 0;
      for (const match of matches) {
        result += replaceWords(original.slice(cursor, match.index));
        result += protectWords ? match[0] : replaceWords(match[0]);
        cursor = match.index + match[0].length;
      }
      result += replaceWords(original.slice(cursor));
      return { text: result, fragment: null };
    }

    // Font-exempt phrases are wrapped only when needed. The span is marked so
    // the observer will never walk it again. All other text is transformed now.
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const match of matches) {
      const before = original.slice(cursor, match.index);
      if (before) appendGeneratedText(fragment, replaceWords(before));

      const phrase = protectWords ? match[0] : replaceWords(match[0]);
      const span = document.createElement('span');
      span.setAttribute('data-tetoos-processed', 'true');
      span.style.setProperty('font-family', originalBodyFont || 'inherit', 'important');
      span.textContent = phrase;
      fragment.append(span);
      cursor = match.index + match[0].length;
    }
    const after = original.slice(cursor);
    if (after) appendGeneratedText(fragment, replaceWords(after));
    return { text: null, fragment };
  }

  // Most nodes are changed in-place (nodeValue only). This does not create
  // childList mutations, so the observer cannot feed its own work endlessly.
  function processTextNode(node) {
    if (!settings.enabled || !node || node.nodeType !== Node.TEXT_NODE || generatedTextNodes.has(node)) return;
    if (shouldSkipTextNode(node)) return;

    const original = node.nodeValue;
    if (!original || !original.trim()) return;

    const replacement = buildReplacement(original, node.parentElement);
    if (replacement.fragment) {
      node.replaceWith(replacement.fragment);
    } else if (replacement.text !== original) {
      node.nodeValue = replacement.text;
    }
  }

  function enqueueRoot(root) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) {
      workQueue.push({ direct: root });
    } else if (root.nodeType === Node.ELEMENT_NODE || root.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      if (isInsidePanel(root)) return;
      if (root.nodeType === Node.ELEMENT_NODE && root.matches?.(
        'script,style,noscript,textarea,input,select,option,video,audio,canvas,iframe,svg,math,' +
        '[contenteditable="true"],#movie_player,#player,ytd-player,ytmusic-player'
      )) return;
      workQueue.push({ root, walker: document.createTreeWalker(root, NodeFilter.SHOW_TEXT) });
    }
    scheduleWork();
  }

  function scheduleWork() {
    if (scheduled || !settings.enabled) return;
    scheduled = true;
    const run = () => {
      scheduled = false;
      let budget = 250;
      while (budget > 0 && workQueue.length) {
        const item = workQueue[0];
        if (item.direct) {
          processTextNode(item.direct);
          workQueue.shift();
          budget--;
          continue;
        }
        let node = item.walker.nextNode();
        if (!node) {
          workQueue.shift();
          continue;
        }
        processTextNode(node);
        budget--;
      }
      if (workQueue.length) scheduleWork();
    };

    if ('requestIdleCallback' in window) {
      requestIdleCallback(run, { timeout: 500 });
    } else {
      setTimeout(run, 40);
    }
  }

  function applyFont() {
    let style = document.getElementById(FONT_STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = FONT_STYLE_ID;
      (document.head || document.documentElement).appendChild(style);
    }

    // Apply to the page's inherited default font only. Avoid overriding every
    // component's explicit font, which can interfere with complex app layouts.
    if (settings.enabled && settings.font) {
      const safeFont = String(settings.font).replace(/["\\;]/g, '');
      style.textContent =
        `body { font-family: "${safeFont}", sans-serif !important; }`;
    } else {
      style.textContent = '';
    }
  }

  function createElement(tag, attrs = {}, parent) {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'text') element.textContent = value;
      else if (key === 'className') element.className = value;
      else element.setAttribute(key, value);
    }
    if (parent) parent.appendChild(element);
    return element;
  }

  async function persist(patch) {
    settings = { ...settings, ...patch };
    phraseCacheSource = null;
    await chrome.storage.local.set(patch);
    applyFont();
    if (settings.enabled) enqueueRoot(document.body);
    else workQueue = [];
  }

  function createPanel() {
    if (document.getElementById(PANEL_ID) || !document.body) return;

    const host = createElement('div', { id: PANEL_ID });
    const shadow = host.attachShadow({ mode: 'open' });
    const style = createElement('style', {}, shadow);
    style.textContent = `
      * { box-sizing:border-box; font-family:Arial,sans-serif; }
      #toggle { position:fixed; bottom:20px; right:20px; width:52px; height:52px;
        border:2px solid #65bfff; border-radius:50%; background:#20202b; color:white;
        font-size:25px; cursor:pointer; z-index:2147483647; }
      #panel { position:fixed; bottom:82px; right:20px; width:290px; max-height:75vh;
        overflow:auto; padding:18px; border-radius:14px; background:#20202b;
        color:white; border:1px solid #65bfff; z-index:2147483647; display:none;
        box-shadow:0 8px 30px #0008; }
      #panel.open { display:block; }
      h2 { margin:0 0 15px; color:#65bfff; font-size:20px; }
      .setting { margin:13px 0; }
      label { display:block; margin-bottom:7px; font-size:13px; }
      input,select,textarea { width:100%; padding:9px; border-radius:7px;
        border:1px solid #555; background:#30303d; color:white; }
      textarea { min-height:76px; resize:vertical; }
      input[type=checkbox] { width:18px; height:18px; }
      .switch { display:flex; align-items:center; justify-content:space-between; gap:8px; }
      .switch label { margin:0; }
      .checks { display:flex; gap:14px; margin-top:9px; }
      .checks label { display:flex; align-items:center; gap:5px; margin:0; }
      button.save { width:100%; padding:11px; margin-top:12px; border:0;
        border-radius:8px; background:#65bfff; color:#111; font-weight:bold; cursor:pointer; }
      .footer { margin-top:12px; color:#999; font-size:11px; text-align:center; }
    `;

    const toggle = createElement('button', {
      id: 'toggle', text: '🎤', title: 'TetoOS Settings', type: 'button'
    }, shadow);
    const panel = createElement('div', { id: 'panel' }, shadow);
    createElement('h2', { text: '🎤 TetoOS' }, panel);

    const enabledRow = createElement('div', { className: 'setting switch' }, panel);
    createElement('label', { for: 'enabled', text: 'TetoOS Enabled' }, enabledRow);
    const enabled = createElement('input', { id: 'enabled', type: 'checkbox' }, enabledRow);

    const presetRow = createElement('div', { className: 'setting' }, panel);
    createElement('label', { for: 'preset', text: 'Replacement preset' }, presetRow);
    const preset = createElement('select', { id: 'preset' }, presetRow);
    for (const name of ['Teto', 'Ribbit', 'Miku', 'custom']) {
      createElement('option', { value: name, text: name === 'custom' ? 'Custom' : name }, preset);
    }

    const wordRow = createElement('div', { className: 'setting' }, panel);
    createElement('label', { for: 'word', text: 'Custom replacement word' }, wordRow);
    const word = createElement('input', { id: 'word', type: 'text', placeholder: 'Enter a word' }, wordRow);

    const fontRow = createElement('div', { className: 'setting' }, panel);
    createElement('label', { for: 'font', text: 'Font' }, fontRow);
    const font = createElement('select', { id: 'font' }, fontRow);
    for (const name of FONT_OPTIONS) createElement('option', { value: name, text: name }, font);

    const excludedRow = createElement('div', { className: 'setting' }, panel);
    createElement('label', { for: 'excluded', text: 'Excluded Words (one per line)' }, excludedRow);
    const excluded = createElement('textarea', {
      id: 'excluded', placeholder: 'Example:\\nOpenAI\\nYouTube\\ndo not replace this phrase'
    }, excludedRow);

    const checks = createElement('div', { className: 'checks' }, excludedRow);
    const fontLabel = createElement('label', {}, checks);
    const excludeFont = createElement('input', { id: 'excludeFont', type: 'checkbox' }, fontLabel);
    fontLabel.append(document.createTextNode('Font'));
    const wordLabel = createElement('label', {}, checks);
    const excludeWord = createElement('input', { id: 'excludeWord', type: 'checkbox' }, wordLabel);
    wordLabel.append(document.createTextNode('Word'));

    const save = createElement('button', { className: 'save', text: 'Save Settings', type: 'button' }, panel);
    createElement('div', { className: 'footer', text: 'TetoOS 2.4.3 • Safer DOM processing' }, panel);

    function sync() {
      enabled.checked = settings.enabled;
      word.value = settings.word;
      preset.value = ['Teto', 'Ribbit', 'Miku'].includes(settings.word) ? settings.word : 'custom';
      font.value = FONT_OPTIONS.includes(settings.font) ? settings.font : 'Arial';
      excluded.value = settings.excludedWords;
      excludeFont.checked = settings.excludeFont;
      excludeWord.checked = settings.excludeWord;
    }
    sync();

    toggle.addEventListener('click', () => panel.classList.toggle('open'));
    preset.addEventListener('change', () => { word.value = preset.value === 'custom' ? '' : preset.value; });

    enabled.addEventListener('change', async () => {
      await persist({ enabled: enabled.checked });
      if (!enabled.checked) location.reload();
    });

    save.addEventListener('click', async () => {
      if (!word.value.trim()) {
        alert('Enter a replacement word first!');
        return;
      }
      await persist({
        word: word.value.trim(),
        font: font.value,
        excludedWords: excluded.value,
        excludeFont: excludeFont.checked,
        excludeWord: excludeWord.checked
      });
      location.reload();
    });

    document.body.appendChild(host);
  }

  async function start() {
    settings = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
    createPanel();
    // Read the site's default font before TetoOS changes the body font.
    originalBodyFont = getComputedStyle(document.body).fontFamily;
    applyFont();

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      const patch = {};
      for (const key of Object.keys(DEFAULTS)) {
        if (changes[key]) patch[key] = changes[key].newValue;
      }
      settings = { ...settings, ...patch };
      phraseCacheSource = null;
      applyFont();
      if (settings.enabled && (patch.word || patch.excludedWords || patch.excludeWord)) {
        enqueueRoot(document.body);
      }
      if (!settings.enabled) workQueue = [];
    });

    // Observe only newly inserted content. We intentionally do not observe
    // characterData, because TetoOS edits text nodes in-place.
    observer = new MutationObserver(mutations => {
      if (!settings.enabled) return;
      for (const mutation of mutations) {
        for (const added of mutation.addedNodes) enqueueRoot(added);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // Initial scan is incremental, so large pages do not get one huge blocking pass.
    enqueueRoot(document.body);
    console.log('🎤 TetoOS 2.4.3 activated (no OCR; incremental DOM scan).');
  }

  if (document.body) start();
  else window.addEventListener('DOMContentLoaded', start, { once: true });
})();