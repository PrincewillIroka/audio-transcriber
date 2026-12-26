importScripts("shared.js");

// Capture runs inside a page's content script, so it dies with that page.
// This worker clears the saved capture state whenever that happens.
const resetCaptureState = () =>
  chrome.storage.local.set({ isCapturing: false, capturingTabId: null });

const resetIfCapturing = async (tabId) => {
  const { capturingTabId } = await chrome.storage.local.get("capturingTabId");
  if (tabId !== undefined && capturingTabId === tabId) {
    await resetCaptureState();
  }
};

// Nothing can still be capturing after a browser restart or extension update
chrome.runtime.onStartup.addListener(resetCaptureState);
chrome.runtime.onInstalled.addListener(resetCaptureState);

// What the toolbar icon does depends on the mode:
// - Floating Top: opens the popup
// - Floating Side: toggles the panel in the page (see handleIconClick)
// - Fixed: toggles Chrome's side panel, which really narrows the page
const POPUP_PAGE = "index.html";

const applyDisplayMode = async (
  mode = AudioTranscriber.DEFAULT_DISPLAY_MODE
) => {
  await chrome.action.setPopup({
    popup: mode === "floating-top" ? POPUP_PAGE : "",
  });
  await chrome.sidePanel.setPanelBehavior({
    openPanelOnActionClick: mode === "fixed",
  });
};

const loadDisplayMode = async () => {
  const { displayMode } = await chrome.storage.local.get("displayMode");
  if (displayMode === "floating") {
    // Name used before there were two floating modes
    await chrome.storage.local.set({ displayMode: "floating-side" });
  } else {
    await applyDisplayMode(displayMode);
  }
};

const switchToPopup = async () => {
  await chrome.storage.local.set({ displayMode: "floating-top" });
  await applyDisplayMode("floating-top");
  await chrome.action.openPopup();
};

// open() must come first: Chrome only allows it directly after a user's click
const switchToSidePanel = async (windowId) => {
  await chrome.sidePanel.open({ windowId });
  await chrome.storage.local.set({ displayMode: "fixed" });
};

const handleIconClick = async (tab) => {
  try {
    await chrome.tabs.sendMessage(tab.id, { action: "TOGGLE_FLOATING_UI" });
  } catch (error) {
    // The panel can't run on this page (e.g. chrome://), so use the popup once
    await chrome.action.setPopup({ tabId: tab.id, popup: POPUP_PAGE });
    try {
      await chrome.action.openPopup();
    } finally {
      await chrome.action.setPopup({ tabId: tab.id, popup: "" });
    }
  }
};

loadDisplayMode();
chrome.action.onClicked.addListener(handleIconClick);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.displayMode) {
    applyDisplayMode(changes.displayMode.newValue);
  }
});

chrome.tabs.onRemoved.addListener(resetIfCapturing);

chrome.runtime.onMessage.addListener((request, sender) => {
  if (request.action === "CAPTURE_STARTED" && sender.tab) {
    chrome.storage.local.set({
      isCapturing: true,
      capturingTabId: sender.tab.id,
      captureError: null,
    });
  } else if (request.action === "LANGUAGE_READY") {
    queueTranslation(true);
  } else if (request.action === "SWITCH_TO_POPUP") {
    switchToPopup().catch((error) =>
      console.error("Failed to open popup:", error)
    );
  } else if (request.action === "SWITCH_TO_SIDE_PANEL" && sender.tab) {
    switchToSidePanel(sender.tab.windowId).catch((error) =>
      console.error("Failed to open side panel:", error)
    );
  } else if (
    request.action === "PAGE_LOADED" &&
    sender.tab &&
    sender.documentLifecycle !== "prerender"
  ) {
    // A fresh page replaced the one that was capturing (reload or crash)
    resetIfCapturing(sender.tab.id);
  }
});

// Translations are made here rather than in each view, so they keep up even when
// the popup is closed. They're saved as { pair, items: { [text]: translation } }.
const TRANSLATOR_PAGE = "translator.html";
let translatorPage = null;

const openTranslatorPage = () => {
  translatorPage ??= (async () => {
    if (!(await chrome.offscreen.hasDocument())) {
      await chrome.offscreen.createDocument({
        url: TRANSLATOR_PAGE,
        reasons: ["WORKERS"],
        justification: "Translate the transcript with Chrome's on-device model",
      });
    }
  })().catch((error) => {
    translatorPage = null;
    throw error;
  });
  return translatorPage;
};

const closeTranslatorPage = async () => {
  translatorPage = null;
  if (await chrome.offscreen.hasDocument()) {
    await chrome.offscreen.closeDocument();
  }
};

const translateTranscript = async (includeLastLine) => {
  const { getLanguagePair, getPairKey, getTranslations, toLines, withDefaults } =
    AudioTranscriber;
  const saved = await chrome.storage.local.get([
    "transcript",
    "translations",
    "settings",
    "isCapturing",
  ]);
  const settings = withDefaults(saved.settings);
  if (!settings.translate) {
    await closeTranslatorPage();
    return;
  }
  const pair = getLanguagePair(settings);
  if (pair.sourceLanguage === pair.targetLanguage) {
    return;
  }

  const texts = toLines(saved.transcript, settings).map(({ text }) => text);
  // The last line is still changing while someone is speaking
  const ready =
    saved.isCapturing && !includeLastLine ? texts.slice(0, -1) : texts;
  const { items } = getTranslations(settings, saved.translations);
  const missing = [...new Set(ready)].filter((text) => text && !(text in items));
  if (!missing.length) {
    return;
  }

  await openTranslatorPage();
  const { results, error } = await chrome.runtime.sendMessage({
    action: "TRANSLATE",
    pair,
    texts: missing,
  });
  const kept = Object.fromEntries(
    texts.filter((text) => text in items).map((text) => [text, items[text]])
  );
  results?.forEach((result, index) => {
    kept[missing[index]] = result;
  });
  await chrome.storage.local.set({
    translations: { pair: getPairKey(settings), items: kept, error: error || null },
  });
};

// One at a time, so that runs don't overwrite each other's results
let translationQueue = Promise.resolve();
const queueTranslation = (includeLastLine) => {
  translationQueue = translationQueue
    .then(() => translateTranscript(includeLastLine))
    .catch((error) => console.error("Translation failed:", error));
};

let lastLineTimer;
chrome.storage.onChanged.addListener((changes, area) => {
  if (
    area === "local" &&
    (changes.transcript || changes.settings || changes.isCapturing)
  ) {
    queueTranslation(false);
    clearTimeout(lastLineTimer);
    lastLineTimer = setTimeout(() => queueTranslation(true), 700);
  }
});
