chrome.action.onClicked.addListener(async (tab) => {
  // Open the side panel when the extension icon is clicked
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch (error) {
    console.error("Failed to open side panel:", error);
  }
});
