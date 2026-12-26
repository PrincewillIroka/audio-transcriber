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

chrome.tabs.onRemoved.addListener(resetIfCapturing);

chrome.runtime.onMessage.addListener((request, sender) => {
  if (request.action === "CAPTURE_STARTED" && sender.tab) {
    chrome.storage.local.set({
      isCapturing: true,
      capturingTabId: sender.tab.id,
    });
  } else if (
    request.action === "PAGE_LOADED" &&
    sender.tab &&
    sender.documentLifecycle !== "prerender"
  ) {
    // A fresh page replaced the one that was capturing (reload or crash)
    resetIfCapturing(sender.tab.id);
  }
});
