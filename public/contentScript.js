// Clear the saved state so the UI never shows a capture that isn't running
const markCaptureStopped = () =>
  chrome.storage.local.set({ isCapturing: false, capturingTabId: null });

// Turn the microphone off, which also clears Chrome's recording indicator
const releaseMicrophone = (audioStream) =>
  audioStream.getTracks().forEach((track) => track.stop());

class FloatingUI {
  constructor() {
    this.uiElement = null;
    this.styleElement = null;
    this.isCapturing = false;
    this.transcript = "";
    this.audioProcessor = null;
    this.init();
  }

  init() {
    this.loadState();
    this.createUI();
    this.handleEvents();
  }

  loadState() {
    chrome.storage.local.get(["isCapturing", "transcript"], (result) => {
      if (result.isCapturing !== undefined) {
        this.isCapturing = result.isCapturing;
      }
      if (result.transcript) {
        this.transcript = result.transcript;
      }
      // Storage loads after the first render, so refresh the panel
      if (this.uiElement) {
        this.createUI();
      }
    });
  }

  createUI() {
    // Remove existing UI if any
    if (this.uiElement) {
      this.uiElement.remove();
    }

    // Create main container
    this.uiElement = document.createElement("div");
    this.uiElement.id = "audio-transcriber-floating-ui";
    this.uiElement.innerHTML = `
      <div class="at-float-header">
        <h3>Audio Transcriber</h3>
        <button class="at-float-close-btn" title="Hide">×</button>
      </div>
      <div class="at-float-controls">
        <button class="at-float-btn at-float-start-btn" ${this.isCapturing ? "disabled" : ""}>Start Capturing</button>
        <button class="at-float-btn at-float-stop-btn" ${!this.isCapturing ? "disabled" : ""}>Stop Capturing</button>
      </div>
      <div class="at-float-transcript">
        <div class="at-float-transcript-header">
          <span>Transcript:</span>
          <button class="at-float-clear-btn">Clear</button>
        </div>
        <div class="at-float-transcript-text">${this.transcript || "No transcript yet. Start capturing to begin."}</div>
      </div>
    `;

    // Add styles
    this.injectStyles();

    // Add event listeners
    this.uiElement.querySelector(".at-float-close-btn").addEventListener("click", () => {
      this.uiElement.style.display = "none";
    });

    this.uiElement.querySelector(".at-float-start-btn").addEventListener("click", () => {
      this.startCapture();
    });

    this.uiElement.querySelector(".at-float-stop-btn").addEventListener("click", () => {
      this.stopCapture();
    });

    this.uiElement.querySelector(".at-float-clear-btn").addEventListener("click", () => {
      this.clearTranscript();
    });

    document.body.appendChild(this.uiElement);

    // Keep the newest text in view
    const transcriptBox = this.uiElement.querySelector(".at-float-transcript");
    transcriptBox.scrollTop = transcriptBox.scrollHeight;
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
        padding: 20px 15px;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        box-sizing: border-box;
        overflow-y: auto;
      }

      .at-float-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 15px;
      }

      .at-float-header h3 {
        margin: 0;
        font-size: 18px;
      }

      .at-float-close-btn {
        background: none;
        border: none;
        font-size: 24px;
        cursor: pointer;
        color: #6b7280;
        padding: 0;
        width: 24px;
        height: 24px;
        line-height: 1;
      }

      .at-float-close-btn:hover {
        color: #374151;
      }

      .at-float-controls {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
        margin-bottom: 15px;
      }

      .at-float-btn {
        background: #1f2937;
        color: white;
        border: none;
        padding: 12px 16px;
        cursor: pointer;
        border-radius: 5px;
        font-size: 14px;
      }

      .at-float-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .at-float-transcript {
        background: #f0f0f0;
        border-radius: 5px;
        padding: 10px;
        min-height: 200px;
        max-height: 400px;
        overflow-y: auto;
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
        background: #ef4444;
        color: white;
        border: none;
        padding: 4px 12px;
        cursor: pointer;
        border-radius: 3px;
        font-size: 12px;
      }

      .at-float-clear-btn:hover {
        background: #dc2626;
      }

      .at-float-transcript-text {
        font-size: 14px;
        color: #000000;
        line-height: 1.5;
        white-space: pre-line;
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
    this.createUI();
  }

  stopCapture() {
    if (this.audioProcessor) {
      this.audioProcessor.stopRecording();
    }
    this.isCapturing = false;
    markCaptureStopped();
    this.createUI();
  }

  clearTranscript() {
    this.transcript = "";
    chrome.storage.local.remove("transcript");
    this.createUI();
  }

  updateTranscript(text) {
    this.transcript = text;
    chrome.storage.local.set({ transcript: text });
    const transcriptText = this.uiElement?.querySelector(".at-float-transcript-text");
    if (transcriptText) {
      transcriptText.textContent = text;
    }
  }

  // Shown in the panel only, so errors never overwrite the saved transcript
  showError(message) {
    const transcriptText = this.uiElement?.querySelector(".at-float-transcript-text");
    if (transcriptText) {
      transcriptText.textContent = message;
    }
  }

  hide() {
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
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      if (request.transcript) {
        this.updateTranscript(request.transcript);
      }
      if (request.action === "TOGGLE_FLOATING_UI") {
        if (this.uiElement) {
          if (this.uiElement.style.display === "none") {
            this.uiElement.style.display = "block";
          } else {
            this.uiElement.style.display = "none";
          }
        } else {
          this.createUI();
        }
      }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local") {
        if (changes.transcript) {
          this.transcript = changes.transcript.newValue || "";
          this.createUI();
        }
        if (changes.isCapturing) {
          this.isCapturing = changes.isCapturing.newValue || false;
          // Capture may have been stopped from the popup or another tab
          if (!this.isCapturing && this.audioProcessor) {
            this.audioProcessor.stopRecording();
          }
          this.createUI();
        }
      }
    });
  }
}

class PageLayoutManager {
  constructor() {
    this.displayMode = "fixed";
    this.styleElement = null;
    this.floatingUI = null;
    this.init();
  }

  init() {
    this.loadDisplayMode();
    this.handleEvents();
  }

  loadDisplayMode() {
    chrome.storage.local.get(["displayMode"], (result) => {
      if (result.displayMode) {
        this.displayMode = result.displayMode;
        this.applyDisplayMode();
      }
    });
  }

  applyDisplayMode() {
    // Remove existing page layout styles
    if (this.styleElement) {
      this.styleElement.remove();
      this.styleElement = null;
    }

    // Hide floating UI if exists
    if (this.floatingUI) {
      this.floatingUI.hide();
      this.floatingUI = null;
    }

    if (this.displayMode === "fixed") {
      // Fixed mode: shift page content to make room for popup
      this.styleElement = document.createElement("style");
      this.styleElement.id = "audio-transcriber-page-styles";
      this.styleElement.textContent = `
        html {
          width: calc(100vw - 400px) !important;
          max-width: calc(100vw - 400px) !important;
        }
        body {
          width: calc(100vw - 400px) !important;
          max-width: calc(100vw - 400px) !important;
          margin-right: 400px !important;
        }
      `;
      document.head.appendChild(this.styleElement);
    } else if (this.displayMode === "floating") {
      // Floating mode: show custom UI that overlays the page
      this.floatingUI = new FloatingUI();
    }
  }

  handleEvents() {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      if (request.action === "SET_DISPLAY_MODE") {
        this.displayMode = request.mode;
        this.applyDisplayMode();
      }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.displayMode) {
        this.displayMode = changes.displayMode.newValue || "fixed";
        this.applyDisplayMode();
      }
    });
  }
}

class CaptureAudio {
  constructor() {
    this.audioProcessor = null;
    this.pageLayoutManager = new PageLayoutManager();
    this.displayMode = "fixed";
    this.loadDisplayMode();
    this.handleEvents();
  }

  loadDisplayMode() {
    chrome.storage.local.get(["displayMode"], (result) => {
      if (result.displayMode) {
        this.displayMode = result.displayMode;
      }
    });
  }

  handleEvents() {
    chrome.runtime.onMessage.addListener(
      async (request, sender, sendResponse) => {
        // Handle capture events from popup (works in both modes)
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
      if (area === "local" && changes.displayMode) {
        this.displayMode = changes.displayMode.newValue || "fixed";
      }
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
new CaptureAudio();

// If this tab was capturing before a reload, that capture is gone
chrome.runtime.sendMessage({ action: "PAGE_LOADED" });

class AudioProcessor {
  constructor() {
    this.audioStream = null;
    this.mediaRecorder = null;
    this.audioChunks = [];
    this.isRecording = false;
    this.speechRecognition = null;
    this.previousTranscript = null; // text from earlier sessions, null until loaded
    this.resultCount = 0;
    this.clearedResultCount = 0;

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
    recognition.lang = "en-US";

    recognition.onresult = (event) => {
      this.resultCount = event.results.length;
      const transcript = Array.from(event.results)
        .slice(this.clearedResultCount)
        .map((result) => result[0])
        .map((result) => result.transcript)
        .join("");

      this.processTranscript(transcript);
    };

    recognition.onerror = (event) => {
      console.error("Speech recognition error:", event.error);
    };

    // Chrome also ends recognition by itself, e.g. after silence or an error
    recognition.onend = () => this.handleUnexpectedStop();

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
      this.speechRecognition.start();
      this.startMediaRecorder();
    } catch (error) {
      console.error("Failed to start recording:", error);
      this.speechRecognition.stop();
      releaseMicrophone(audioStream);
      markCaptureStopped();
      return false;
    }

    this.isRecording = true;
    this.loadPreviousTranscript();
    return true;
  }

  // New sessions add to the saved transcript instead of replacing it
  loadPreviousTranscript() {
    this.previousTranscript = null;
    this.resultCount = 0;
    this.clearedResultCount = 0;
    chrome.storage.local.get("transcript", ({ transcript }) => {
      this.previousTranscript = transcript || "";
    });
  }

  startMediaRecorder() {
    this.mediaRecorder = new MediaRecorder(this.audioStream, {
      mimeType: "audio/webm",
    });
    this.audioChunks = [];

    this.mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        this.audioChunks.push(event.data);
        // this.transcribeAudioChunk(event.data);
      }
    };

    this.mediaRecorder.start();
  }

  stopRecording() {
    if (!this.isRecording) {
      return;
    }
    // Cleared first so recognition's onend knows this stop was intended
    this.isRecording = false;
    this.speechRecognition.stop();
    if (this.mediaRecorder.state !== "inactive") {
      this.mediaRecorder.stop();
    }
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
    // Every result repeats the whole session, so skipping one loses nothing
    if (!transcript || this.previousTranscript === null) {
      return;
    }
    // Save to storage so it persists, with each session on its own line
    chrome.storage.local.set({
      transcript: this.previousTranscript
        ? `${this.previousTranscript}\n${transcript}`
        : transcript,
    });
  }
}
