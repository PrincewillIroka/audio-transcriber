const {
  PHRASE_BREAK,
  SPEAKER_BREAK,
  SESSION_BREAK,
  countWords,
  createClickGuard,
  getTranslations,
  joinResults,
  toLines,
  withDefaults,
} = AudioTranscriber;

// Kept up to date here because recording has to start without waiting
let settings = withDefaults();
chrome.storage.local.get("settings", (result) => {
  settings = withDefaults(result.settings);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings) {
    settings = withDefaults(changes.settings.newValue);
  }
});

// Clear the saved state so the UI never shows a capture that isn't running
const markCaptureStopped = (captureError = null) =>
  chrome.storage.local.set({
    isCapturing: false,
    capturingTabId: null,
    captureError,
  });

// Calls onChange with how many seconds ago a different person started speaking.
// Stops by itself when the microphone is released.
const listenForSpeakers = async (audioStream, onChange) => {
  try {
    const [track] = audioStream.getAudioTracks();
    const { readable } = new MediaStreamTrackProcessor({ track });
    const reader = readable.getReader();
    let detect = null;
    for (;;) {
      const { done, value: audio } = await reader.read();
      if (done) {
        return;
      }
      detect ??= createSpeakerDetector(audio.sampleRate, onChange);
      const samples = new Float32Array(audio.numberOfFrames);
      audio.copyTo(samples, { planeIndex: 0, format: "f32-planar" });
      audio.close();
      detect(samples);
    }
  } catch (error) {
    // Transcribing works without this
    console.warn("Can't notice speaker changes:", error);
  }
};

// Words appear a moment after they're said
const WORD_DELAY = 400;

// Speech recognition errors that restarting can't fix
const FATAL_SPEECH_ERRORS = {
  "not-allowed": "Capturing stopped: microphone access is blocked.",
  "service-not-allowed": "Capturing stopped: speech recognition is blocked.",
  "audio-capture": "Capturing stopped: no microphone was found.",
  "language-not-supported":
    "Capturing stopped: the spoken language isn't supported.",
};
const MAX_FAILED_RESTARTS = 6;

// Turn the microphone off, which also clears Chrome's recording indicator
const releaseMicrophone = (audioStream) =>
  audioStream.getTracks().forEach((track) => track.stop());

const MICROPHONE_ICON = `
  <rect x="9" y="2" width="6" height="12" rx="3" />
  <path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8" />
`;
const STOP_ICON = `
  <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
`;

const emptyTranscript = (isCapturing) => `
  <span class="at-float-empty-icon">
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      ${MICROPHONE_ICON}
    </svg>
  </span>
  <span class="at-float-empty-title">${isCapturing ? "Listening…" : "No transcript yet"}</span>
  ${isCapturing ? "" : '<span class="at-float-empty-hint">Start capturing to begin</span>'}
`;

// The in-page panel for Floating Side, the only mode that draws in the page.
// Floating Top is the toolbar popup and Fixed is Chrome's own side panel.
// There is one per page, shown or hidden as modes change.
class FloatingUI {
  constructor({ onClose, onModeChange }) {
    this.onClose = onClose;
    this.onModeChange = onModeChange;
    this.uiElement = null;
    this.styleElement = null;
    this.isCapturing = false;
    this.transcript = "";
    this.translations = null;
    this.captureError = null;
    this.isSettingsOpen = false;
    this.isNewClick = createClickGuard();
    this.audioProcessor = null;
    this.init();
  }

  init() {
    this.loadState();
    this.handleEvents();
  }

  show() {
    this.createUI();
  }

  // Redraw, but never bring back a panel that is hidden
  // or reload the settings while they're in use
  refresh() {
    if (!this.uiElement || this.isSettingsOpen) {
      return;
    }
    // Redrawing replaces the buttons, so a click in progress would be lost
    if (this.uiElement.matches(":active")) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => this.refresh(), 100);
      return;
    }
    this.createUI();
  }

  loadState() {
    chrome.storage.local.get(["isCapturing", "transcript", "translations", "captureError"], (result) => {
      if (result.isCapturing !== undefined) {
        this.isCapturing = result.isCapturing;
      }
      if (result.transcript) {
        this.transcript = result.transcript;
      }
      this.translations = result.translations;
      this.captureError = result.captureError;
      this.refresh();
    });
  }

  createUI() {
    const modeButton = (mode, label, description) =>
      `<button class="at-float-mode-btn ${mode === "floating-side" ? "active" : ""}" data-mode="${mode}" data-tooltip="${description}">${label}</button>`;

    const tabs = `
        ${modeButton("floating-top", "Floating Top", "Popup floats over the top of the page")}
        ${modeButton("floating-side", "Floating Side", "Overlay panel docked to the right, full height")}
        ${modeButton("fixed", "Fixed", "Page shifts to make room for the extension")}
        <button class="at-float-settings-btn" aria-label="Settings" title="Settings">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-2.8 1.17V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-2.9-1.17l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 3.09 14H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.17-2.9l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 2.9 1.17l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 20.91 10H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
    `;

    const settingsHeader = `
        <button class="at-float-back-btn" aria-label="Back" title="Back">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M19 12H5M12 19l-7-7 7-7" />
          </svg>
        </button>
        <h2 class="at-float-settings-title">Settings</h2>
    `;

    // Follow the newest text, unless the user scrolled up to read
    const oldText = this.uiElement?.querySelector(".at-float-transcript-text");
    const oldScrollTop = oldText?.scrollTop;
    const followText =
      !oldText ||
      oldText.scrollHeight - oldText.clientHeight - oldScrollTop < 20;

    // Remove existing UI if any
    if (this.uiElement) {
      this.uiElement.remove();
    }

    // Create main container
    this.uiElement = document.createElement("div");
    this.uiElement.id = "audio-transcriber-floating-ui";
    this.uiElement.innerHTML = `
      <div class="at-float-modes">
        ${this.isSettingsOpen ? settingsHeader : tabs}
        <button class="at-float-close-btn" aria-label="Close">×</button>
      </div>
      <div class="at-float-content">
        <div class="at-float-controls">
          <button class="at-float-capture-btn ${this.isCapturing ? "capturing" : ""}">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              ${this.isCapturing ? STOP_ICON : MICROPHONE_ICON}
            </svg>
            ${this.isCapturing ? "Stop Capturing" : "Start Capturing"}
          </button>
        </div>
        <div class="at-float-transcript">
          <div class="at-float-transcript-header">
            <span>Transcript:</span>
            <button class="at-float-clear-btn">Clear</button>
          </div>
          <div class="at-float-transcript-text ${this.transcript ? "" : "empty"}">${this.transcript ? "" : emptyTranscript(this.isCapturing)}</div>
        </div>
      </div>
    `;

    // Add styles
    this.injectStyles();

    // Add event listeners
    this.uiElement.querySelector(".at-float-close-btn").addEventListener("click", () => {
      this.onClose();
    });

    this.uiElement.querySelectorAll(".at-float-mode-btn").forEach((button) => {
      button.addEventListener("click", () => this.onModeChange(button.dataset.mode));
    });

    // Only one of these is shown at a time
    this.uiElement
      .querySelector(".at-float-settings-btn, .at-float-back-btn")
      .addEventListener("click", () => {
        this.isSettingsOpen = !this.isSettingsOpen;
        this.createUI();
      });

    this.uiElement.querySelector(".at-float-capture-btn").addEventListener("click", () => {
      if (!this.isNewClick()) {
        return;
      }
      if (this.isCapturing) {
        this.stopCapture();
      } else {
        this.startCapture();
      }
    });

    this.uiElement.querySelector(".at-float-clear-btn").addEventListener("click", () => {
      this.clearTranscript();
    });

    const newText = this.uiElement.querySelector(".at-float-transcript-text");
    if (this.transcript) {
      this.renderTranscript(newText);
    }
    if (this.captureError) {
      const errorLine = document.createElement("div");
      errorLine.className = "at-float-capture-error";
      errorLine.textContent = this.captureError;
      newText.before(errorLine);
    }
    if (this.isSettingsOpen) {
      this.showSettings();
    }

    document.body.appendChild(this.uiElement);

    newText.scrollTop = followText ? newText.scrollHeight : oldScrollTop;
  }

  renderTranscript(container) {
    const addLine = (className, text) => {
      const line = document.createElement("div");
      line.className = className;
      line.textContent = text;
      container.appendChild(line);
    };
    const { items, error } = getTranslations(settings, this.translations);
    toLines(this.transcript, settings).forEach(({ label, text }) => {
      addLine("at-float-line", label ? `${label} ${text}` : text);
      if (items[text]) {
        addLine("at-float-translation", items[text]);
      }
    });
    if (error) {
      addLine("at-float-translation-error", error);
    }
  }

  // The settings are an extension page, because Chrome only lets the extension
  // itself (not the website) download a language for it
  showSettings() {
    const frame = document.createElement("iframe");
    frame.className = "at-float-settings";
    frame.title = "Audio Transcriber settings";
    frame.allow = "translator";
    frame.src = chrome.runtime.getURL("index.html");
    this.uiElement.querySelector(".at-float-content").replaceChildren(frame);
  }

  injectStyles() {
    if (this.styleElement) {
      this.styleElement.remove();
    }

    this.styleElement = document.createElement("style");
    this.styleElement.id = "audio-transcriber-floating-styles";
    this.styleElement.textContent = `
      #audio-transcriber-floating-ui {
        position: fixed;
        top: 0;
        right: 0;
        bottom: 0;
        width: 400px;
        background: #ffffff;
        border-radius: 0;
        box-shadow: -4px 0 20px rgba(0, 0, 0, 0.15);
        z-index: 10000;
        padding: 0 15px 15px;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        overflow-y: auto;
      }

      .at-float-modes {
        position: relative;
        display: flex;
        flex-shrink: 0;
        margin: 0 -15px 15px;
        border-bottom: 1px solid #e5e7eb;
      }

      .at-float-mode-btn {
        flex: 1;
        background: none;
        color: #6b7280;
        border: none;
        border-bottom: 2px solid transparent;
        margin-bottom: -1px;
        padding: 12px 4px;
        cursor: pointer;
        font-size: 13px;
      }

      .at-float-mode-btn:hover {
        color: #1f2937;
      }

      .at-float-mode-btn.active {
        color: #1f2937;
        font-weight: 600;
        border-bottom-color: #1f2937;
      }

      .at-float-mode-btn::after {
        content: attr(data-tooltip);
        position: absolute;
        top: calc(100% + 6px);
        left: 15px;
        right: 15px;
        z-index: 1;
        padding: 6px 8px;
        border-radius: 5px;
        background: #374151;
        color: white;
        font-size: 12px;
        font-weight: 400;
        text-align: center;
        opacity: 0;
        pointer-events: none;
      }

      .at-float-mode-btn:hover::after,
      .at-float-mode-btn:focus-visible::after {
        opacity: 1;
        transition: opacity 0.15s 0.3s;
      }

      .at-float-settings-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        background: none;
        border: none;
        padding: 0;
        cursor: pointer;
        color: #6b7280;
      }

      .at-float-settings-btn:hover,
      .at-float-back-btn:hover {
        color: #1f2937;
      }

      .at-float-back-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 44px;
        background: none;
        border: none;
        padding: 0;
        cursor: pointer;
        color: #6b7280;
      }

      /* Same height as the tabs, so the row doesn't jump */
      .at-float-settings-title {
        flex: 1;
        margin: 0;
        font-size: 15px;
        font-weight: 600;
        line-height: 40px;
        color: #1f2937;
      }

      .at-float-content {
        display: flex;
        flex-direction: column;
        flex: 1 1 auto;
        min-height: 0;
      }

      .at-float-settings {
        flex: 1 1 0;
        margin: 0 -15px;
        border: none;
      }

      .at-float-line + .at-float-line,
      .at-float-translation + .at-float-line {
        margin-top: 4px;
      }

      .at-float-translation {
        font-size: 13px;
        color: #2563eb;
      }

      .at-float-capture-error,
      .at-float-translation-error {
        margin-top: 8px;
        font-size: 12px;
        color: #b91c1c;
      }

      .at-float-close-btn {
        width: 36px;
        background: none;
        border: none;
        padding: 0;
        font-size: 22px;
        line-height: 1;
        cursor: pointer;
        color: #6b7280;
      }

      .at-float-close-btn:hover {
        color: #1f2937;
      }

      .at-float-controls {
        margin-bottom: 15px;
      }

      .at-float-capture-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        width: 100%;
        background: #1f2937;
        color: white;
        border: none;
        padding: 12px 16px;
        cursor: pointer;
        border-radius: 5px;
        font-size: 14px;
      }

      .at-float-capture-btn:hover {
        background: #374151;
      }

      .at-float-capture-btn.capturing {
        background: #dc2626;
      }

      .at-float-capture-btn.capturing:hover {
        background: #b91c1c;
      }

      .at-float-transcript {
        background: #f0f0f0;
        border-radius: 5px;
        padding: 10px;
        display: flex;
        flex-direction: column;
        flex: 1 1 0;
        min-height: 150px;
        box-sizing: border-box;
      }

      .at-float-transcript-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 5px;
      }

      .at-float-transcript-header span {
        font-size: 15px;
        font-weight: 500;
        text-decoration: underline;
      }

      .at-float-clear-btn {
        background: none;
        color: #6b7280;
        border: none;
        padding: 4px 12px;
        cursor: pointer;
        border-radius: 3px;
        font-size: 12px;
      }

      .at-float-clear-btn:hover {
        background: #e5e7eb;
        color: #1f2937;
      }

      .at-float-transcript-text {
        font-size: 14px;
        color: #000000;
        line-height: 1.5;
        white-space: pre-line;
        overflow-wrap: anywhere;
        flex: 1 1 0;
        min-height: 0;
        overflow-y: auto;
      }

      .at-float-transcript-text.empty {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
      }

      .at-float-empty-icon {
        display: flex;
        padding: 12px;
        margin-bottom: 10px;
        border-radius: 50%;
        background: #e5e7eb;
        color: #6b7280;
      }

      .at-float-empty-title {
        font-weight: 600;
        color: #374151;
      }

      .at-float-empty-hint {
        font-size: 12px;
        color: #6b7280;
      }

      /* Styled so the scrollbar stays visible when macOS would hide it */
      .at-float-transcript-text::-webkit-scrollbar {
        width: 8px;
      }

      .at-float-transcript-text::-webkit-scrollbar-thumb {
        background: #9ca3af;
        border-radius: 4px;
      }
    `;

    document.head.appendChild(this.styleElement);
  }

  async startCapture() {
    let audioStream;
    try {
      audioStream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      });
    } catch (error) {
      console.error("Get user permission failed:", error);
      this.showError("Error: Microphone access denied. Please allow microphone access.");
      return;
    }
    if (!this.audioProcessor) {
      this.audioProcessor = new AudioProcessor();
    }
    if (!this.audioProcessor.startRecording(audioStream)) {
      return;
    }
    this.isCapturing = true;
    // The background script saves the state along with this tab's id
    chrome.runtime.sendMessage({ action: "CAPTURE_STARTED" });
    this.refresh();
  }

  stopCapture() {
    if (this.audioProcessor) {
      this.audioProcessor.stopRecording();
    }
    this.isCapturing = false;
    markCaptureStopped();
    this.refresh();
  }

  clearTranscript() {
    this.transcript = "";
    chrome.storage.local.remove("transcript");
    this.refresh();
  }

  // Shown in the panel only, so errors never overwrite the saved transcript
  showError(message) {
    const transcriptText = this.uiElement?.querySelector(".at-float-transcript-text");
    if (transcriptText) {
      transcriptText.classList.remove("empty");
      transcriptText.textContent = message;
    }
  }

  hide() {
    this.isSettingsOpen = false;
    if (this.uiElement) {
      this.uiElement.remove();
      this.uiElement = null;
    }
    if (this.styleElement) {
      this.styleElement.remove();
      this.styleElement = null;
    }
  }

  handleEvents() {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local") {
        if (changes.translations) {
          this.translations = changes.translations.newValue;
          this.refresh();
        }
        if (changes.captureError) {
          this.captureError = changes.captureError.newValue;
          this.refresh();
        }
        if (changes.settings) {
          this.refresh();
        }
        if (changes.transcript) {
          this.transcript = changes.transcript.newValue || "";
          this.refresh();
        }
        if (changes.isCapturing) {
          this.isCapturing = changes.isCapturing.newValue || false;
          // Capture may have been stopped from the popup or another tab
          if (!this.isCapturing && this.audioProcessor) {
            this.audioProcessor.stopRecording();
          }
          this.refresh();
        }
      }
    });
  }
}

class PageLayoutManager {
  constructor() {
    this.displayMode = "floating-top";
    this.floatingUI = new FloatingUI({
      onClose: () => this.floatingUI.hide(),
      onModeChange: (mode) => this.changeMode(mode),
    });
    this.init();
  }

  init() {
    chrome.storage.local.get(["displayMode"], (result) => {
      this.applyDisplayMode(result.displayMode);
    });
    this.handleEvents();
  }

  applyDisplayMode(mode) {
    this.displayMode = mode;
    if (mode === "floating-side") {
      this.floatingUI.show();
    } else {
      this.floatingUI.hide();
    }
  }

  changeMode(mode) {
    if (mode !== "floating-side") {
      this.floatingUI.hide();
    }
    if (mode === "floating-top") {
      // The background script saves the mode and opens the popup
      chrome.runtime.sendMessage({ action: "SWITCH_TO_POPUP" });
    } else if (mode === "fixed") {
      // Only the background script can open Chrome's side panel
      chrome.runtime.sendMessage({ action: "SWITCH_TO_SIDE_PANEL" });
    }
  }

  handleEvents() {
    // Sent when the toolbar icon is clicked in Floating Side mode
    chrome.runtime.onMessage.addListener((request) => {
      if (request.action === "TOGGLE_FLOATING_UI" && this.displayMode === "floating-side") {
        if (this.floatingUI.uiElement) {
          this.floatingUI.hide();
        } else {
          this.floatingUI.show();
        }
      }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.displayMode) {
        this.applyDisplayMode(changes.displayMode.newValue);
      }
    });
  }
}

class CaptureAudio {
  constructor() {
    this.audioProcessor = null;
    this.pageLayoutManager = new PageLayoutManager();
    this.handleEvents();
  }

  shutDown() {
    const { floatingUI } = this.pageLayoutManager;
    floatingUI.hide();
    floatingUI.audioProcessor?.stopRecording();
    this.audioProcessor?.stopRecording();
  }

  handleEvents() {
    chrome.runtime.onMessage.addListener(
      async (request, sender, sendResponse) => {
        // Handle capture events from popup (Floating Top mode)
        if (request.action === "START_CAPTURE") {
          let audioStream;
          try {
            audioStream = await navigator.mediaDevices.getUserMedia({
              audio: true,
              video: false,
            });
          } catch (error) {
            console.error("Get user permission failed:", error);
            chrome.runtime.sendMessage({
              transcript: "Error: Microphone access denied. Please allow microphone access."
            });
            markCaptureStopped();
            return;
          }
          if (!this.audioProcessor) {
            this.audioProcessor = new AudioProcessor();
          }
          // The user may have pressed Stop while the permission prompt was open
          const { isCapturing } = await chrome.storage.local.get("isCapturing");
          if (isCapturing) {
            this.audioProcessor.startRecording(audioStream);
          } else {
            releaseMicrophone(audioStream);
          }
        } else if (request.action === "STOP_CAPTURE") {
          if (this.audioProcessor) {
            this.audioProcessor.stopRecording();
          }
        }
      }
    );

    chrome.storage.onChanged.addListener((changes, area) => {
      // Capture may have been stopped from the floating panel or another tab
      if (
        area === "local" &&
        changes.isCapturing &&
        !changes.isCapturing.newValue &&
        this.audioProcessor
      ) {
        this.audioProcessor.stopRecording();
      }
    });
  }
}

//Run class constructor
const captureAudio = new CaptureAudio();

// Reloading or updating the extension cuts this script off from it, which would
// leave behind a panel that no longer responds, so clean up when that happens
const connectionCheck = setInterval(() => {
  if (!chrome.runtime?.id) {
    clearInterval(connectionCheck);
    captureAudio.shutDown();
  }
}, 1000);

// If this tab was capturing before a reload, that capture is gone
chrome.runtime.sendMessage({ action: "PAGE_LOADED" });

class AudioProcessor {
  constructor() {
    this.audioStream = null;
    this.isRecording = false;
    this.speechRecognition = null;
    this.previousTranscript = null; // text saved so far, null until loaded
    this.previousBreak = SESSION_BREAK;
    this.restartTimer = null;
    this.failedRestarts = 0;
    this.silenceTimer = null;
    this.lastHeardAt = 0;
    this.resultCount = 0;
    this.clearedResultCount = 0;
    this.results = [];
    this.wordCounts = []; // { time, count } as words come in
    this.speakerChanges = []; // word counts where the speaker changed

    // After a clear, drop earlier sessions and everything heard so far
    chrome.storage.onChanged.addListener((changes, area) => {
      if (
        area === "local" &&
        changes.transcript &&
        changes.transcript.newValue === undefined
      ) {
        this.previousTranscript = "";
        this.clearedResultCount = this.resultCount;
      }
      // A new silence limit applies right away
      if (area === "local" && changes.settings) {
        this.waitForSilence();
      }
    });

    // Leaving the page ends the capture
    window.addEventListener("pagehide", () => this.handleUnexpectedStop());
  }

  handleUnexpectedStop() {
    if (this.isRecording) {
      this.stopRecording();
      markCaptureStopped();
    }
  }

  initSpeechRecognition() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      console.error("Web Speech API not supported");
      chrome.runtime.sendMessage({
        transcript: "Error: Web Speech API not supported in this browser."
      });
      return null;
    }

    const recognition = new SpeechRecognition();

    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = (event) => {
      this.hasResults = true;
      this.lastHeardAt = Date.now();
      this.waitForSilence();
      this.resultCount = event.results.length;
      this.results = Array.from(event.results, ([result]) => result.transcript);
      this.wordCounts.push({
        time: Date.now(),
        count: countWords(this.results, settings.spokenLanguage),
      });
      this.updateTranscript();
    };

    recognition.onerror = (event) => {
      // Silence is normal, and Chrome reports it as an error
      if (event.error !== "no-speech") {
        console.error("Speech recognition error:", event.error);
        this.lastError = event.error;
      }
    };

    // Chrome also ends recognition by itself, e.g. after silence
    recognition.onend = () => this.keepListening();

    return recognition;
  }

  // Takes ownership of the stream and releases it when recording stops.
  // Returns whether recording is running.
  startRecording(audioStream) {
    if (this.isRecording) {
      releaseMicrophone(audioStream);
      return true;
    }
    this.audioStream = audioStream;

    if (!this.speechRecognition) {
      this.speechRecognition = this.initSpeechRecognition();
    }

    if (!this.speechRecognition) {
      releaseMicrophone(audioStream);
      markCaptureStopped();
      return false;
    }

    try {
      this.startListening();
    } catch (error) {
      console.error("Failed to start recording:", error);
      this.speechRecognition.stop();
      releaseMicrophone(audioStream);
      markCaptureStopped();
      return false;
    }

    this.isRecording = true;
    listenForSpeakers(audioStream, (secondsAgo) =>
      this.handleSpeakerChange(secondsAgo)
    );
    this.failedRestarts = 0;
    this.lastHeardAt = Date.now();
    this.waitForSilence();
    this.loadPreviousTranscript(SESSION_BREAK);
    return true;
  }

  updateTranscript() {
    this.processTranscript(
      joinResults(
        this.results,
        this.speakerChanges,
        settings.spokenLanguage,
        this.clearedResultCount
      )
    );
  }

  // Start a new line at the word where the new voice came in
  handleSpeakerChange(secondsAgo) {
    if (!this.isRecording) {
      return;
    }
    const changedAt = Date.now() - secondsAgo * 1000 + WORD_DELAY;
    const heardBefore = this.wordCounts.filter(({ time }) => time <= changedAt);
    const count = heardBefore.at(-1)?.count ?? 0;
    if (count) {
      this.speakerChanges.push(count);
    } else if (this.previousBreak === PHRASE_BREAK) {
      // Nothing heard yet since listening restarted
      this.previousBreak = SPEAKER_BREAK;
    }
    this.updateTranscript();
  }

  // Stop capturing once nothing has been said for the time chosen in Settings
  waitForSilence() {
    clearTimeout(this.silenceTimer);
    const minutes = settings.silenceMinutes;
    if (!this.isRecording || !minutes) {
      return;
    }
    const stopAt = this.lastHeardAt + minutes * 60 * 1000;
    this.silenceTimer = setTimeout(() => {
      this.giveUp(
        `Capturing stopped after ${minutes} ${minutes === 1 ? "minute" : "minutes"} of silence.`
      );
    }, stopAt - Date.now());
  }

  startListening() {
    this.lastError = null;
    this.hasResults = false;
    this.listeningSince = Date.now();
    this.speechRecognition.lang = settings.spokenLanguage;
    this.speechRecognition.start();
  }

  // Capturing goes on until the user or the silence limit stops it, so listen again whenever Chrome
  // ends recognition, unless something is really wrong
  keepListening() {
    if (!this.isRecording) {
      return;
    }
    if (FATAL_SPEECH_ERRORS[this.lastError]) {
      this.giveUp(FATAL_SPEECH_ERRORS[this.lastError]);
      return;
    }

    const endedAtOnce = Date.now() - this.listeningSince < 1000;
    const hasFailed = !this.hasResults && (this.lastError || endedAtOnce);
    this.failedRestarts = hasFailed ? this.failedRestarts + 1 : 0;
    if (this.failedRestarts > MAX_FAILED_RESTARTS) {
      this.giveUp(
        this.lastError === "network"
          ? "Capturing stopped: speech recognition needs an internet connection."
          : "Capturing stopped: speech recognition keeps failing. Try starting again."
      );
      return;
    }

    // Wait longer after each failure: 0.5s, 1s, 2s, 4s...
    const delay = hasFailed ? 250 * 2 ** this.failedRestarts : 0;
    this.restartTimer = setTimeout(() => {
      try {
        this.startListening();
        this.loadPreviousTranscript(PHRASE_BREAK);
      } catch (error) {
        console.error("Failed to restart listening:", error);
        this.keepListening();
      }
    }, delay);
  }

  giveUp(message) {
    this.stopRecording();
    markCaptureStopped(message);
  }

  // Recognition starts from nothing each time, so add to the saved transcript
  // instead of replacing it
  loadPreviousTranscript(previousBreak) {
    this.previousBreak = previousBreak;
    this.previousTranscript = null;
    this.resultCount = 0;
    this.clearedResultCount = 0;
    this.results = [];
    this.wordCounts = [];
    this.speakerChanges = [];
    chrome.storage.local.get("transcript", ({ transcript }) => {
      this.previousTranscript = transcript || "";
    });
  }

  stopRecording() {
    if (!this.isRecording) {
      return;
    }
    // Cleared first so recognition's onend knows this stop was intended
    this.isRecording = false;
    clearTimeout(this.restartTimer);
    clearTimeout(this.silenceTimer);
    this.speechRecognition.stop();
    releaseMicrophone(this.audioStream);
  }

  processTranscript(transcript) {
    const processedTranscript = this.cleanTranscript(transcript);

    this.displayTranscript(processedTranscript);
  }

  cleanTranscript(transcript) {
    if (!transcript || transcript.trim() === "") {
      return "";
    }
    return transcript.trim();
  }

  displayTranscript(transcript) {
    // Every result repeats the earlier ones, so skipping one loses nothing
    if (!transcript || this.previousTranscript === null) {
      return;
    }
    // Save to storage so it persists
    chrome.storage.local.set({
      transcript: this.previousTranscript
        ? `${this.previousTranscript}${this.previousBreak}${transcript}`
        : transcript,
    });
  }
}
