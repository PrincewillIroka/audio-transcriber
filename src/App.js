/*global chrome*/
import { useState, useEffect, useRef } from "react";
import Settings from "./Settings";
import "./App.css";

const {
  DEFAULT_DISPLAY_MODE,
  createClickGuard,
  getTranslations,
  toLines,
  withDefaults,
} = window.AudioTranscriber;

const isNewClick = createClickGuard();

// The in-page panel shows this page in a frame, only for its settings
const IS_SETTINGS_FRAME = window.self !== window.top;

const DISPLAY_MODES = [
  {
    id: "floating-top",
    label: "Floating Top",
    description: "Popup floats over the top of the page",
  },
  {
    id: "floating-side",
    label: "Floating Side",
    description: "Overlay panel docked to the right, full height",
  },
  {
    id: "fixed",
    label: "Fixed",
    description: "Page shifts to make room for the extension",
  },
];

// Fixed mode shows this same app in Chrome's side panel instead of the popup
const IS_SIDE_PANEL =
  new URLSearchParams(window.location.search).get("view") === "side-panel";
const OWN_MODE = IS_SIDE_PANEL ? "fixed" : "floating-top";

const EmptyTranscript = ({ isCapturing }) => (
  <>
    <span className="empty-icon">
      <svg
        viewBox="0 0 24 24"
        width="24"
        height="24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="9" y="2" width="6" height="12" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8" />
      </svg>
    </span>
    <span className="empty-title">
      {isCapturing ? "Listening…" : "No transcript yet"}
    </span>
    {!isCapturing && (
      <span className="empty-hint">Start capturing to begin</span>
    )}
  </>
);

const TranscriptLines = ({ transcript, settings, translations }) => {
  const { items, error } = getTranslations(settings, translations);
  return (
    <>
      {toLines(transcript, settings).map(({ label, text }, index) => (
        <div key={index} className="transcript-line">
          {label ? `${label} ${text}` : text}
          {items[text] && (
            <div className="transcript-translation">{items[text]}</div>
          )}
        </div>
      ))}
      {error && <div className="translation-error">{error}</div>}
    </>
  );
};

function App() {
  const [isCapturing, setIsCapturing] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [translations, setTranslations] = useState(null);
  const [captureError, setCaptureError] = useState(null);
  const [settings, setSettings] = useState(withDefaults());
  const [isSettingsOpen, setIsSettingsOpen] = useState(IS_SETTINGS_FRAME);
  const [displayMode, setDisplayMode] = useState(OWN_MODE);
  const transcriptRef = useRef(null);
  const followTextRef = useRef(true);
  const windowIdRef = useRef(null);

  // Follow the newest text, unless the user scrolled up to read
  useEffect(() => {
    if (followTextRef.current && transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  }, [transcript, translations, settings, isSettingsOpen]);

  const handleTranscriptScroll = ({ currentTarget: el }) => {
    followTextRef.current = el.scrollHeight - el.clientHeight - el.scrollTop < 20;
  };

  // The side panel can also be opened from Chrome's own menu, so make sure the
  // saved mode matches; otherwise it would stay open when switching modes
  useEffect(() => {
    if (IS_SIDE_PANEL) {
      window.chrome.storage.local.set({ displayMode: "fixed" });
    }
  }, []);

  // Looked up early because the side panel must open right after a click
  useEffect(() => {
    window.chrome?.windows?.getCurrent().then(({ id }) => {
      windowIdRef.current = id;
    });
  }, []);

  // Load transcript from storage on mount
  useEffect(() => {
    const loadFromStorage = async () => {
      const chrome = window.chrome;
      if (chrome && chrome.storage) {
        const result = await chrome.storage.local.get([
          "transcript",
          "translations",
          "captureError",
          "settings",
          "isCapturing",
          "displayMode",
        ]);
        setTranslations(result.translations);
        setCaptureError(result.captureError);
        setSettings(withDefaults(result.settings));
        if (result.transcript) {
          setTranscript(result.transcript);
        }
        if (result.isCapturing !== undefined) {
          setIsCapturing(result.isCapturing);
        }
        if (result.displayMode) {
          setDisplayMode(result.displayMode);
        }
      }
    };

    loadFromStorage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen for storage changes
  useEffect(() => {
    const chrome = window.chrome;
    if (chrome && chrome.storage) {
      const handleStorageChange = (changes, area) => {
        if (area === "local" && changes.transcript) {
          setTranscript(changes.transcript.newValue || "");
        }
        if (area === "local" && changes.translations) {
          setTranslations(changes.translations.newValue);
        }
        if (area === "local" && changes.captureError) {
          setCaptureError(changes.captureError.newValue);
        }
        if (area === "local" && changes.settings) {
          setSettings(withDefaults(changes.settings.newValue));
        }
        if (area === "local" && changes.isCapturing) {
          setIsCapturing(changes.isCapturing.newValue || false);
        }
        if (area === "local" && changes.displayMode) {
          setDisplayMode(changes.displayMode.newValue || DEFAULT_DISPLAY_MODE);
          // Give the page its full width back when leaving Fixed
          if (IS_SIDE_PANEL && changes.displayMode.newValue !== "fixed") {
            window.close();
          }
        }
      };

      chrome.storage.onChanged.addListener(handleStorageChange);
      return () => chrome.storage.onChanged.removeListener(handleStorageChange);
    }
  }, []);

  const handleMessages = () => {
    const chrome = window.chrome;
    if (chrome && chrome.runtime) {
      chrome.runtime.onMessage.addListener(function (
        request,
        sender,
        sendResponse
      ) {
        if (request.transcript) {
          setTranscript(request.transcript);
        }
      });
    }
  };

  useEffect(() => {
    handleMessages();
  }, []);

  async function handeMediaCapture(value) {
    try {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      let action, isCapturing;

      if (value === "start") {
        action = "START_CAPTURE";
        isCapturing = true;
      } else if (value === "stop") {
        action = "STOP_CAPTURE";
        isCapturing = false;
      }

      setIsCapturing(isCapturing);
      // Save capturing state to storage
      await chrome.storage.local.set({
        isCapturing,
        capturingTabId: isCapturing ? tab.id : null,
        captureError: null,
      });

      // Send message to content script to start/stop capture
      await chrome.tabs.sendMessage(tab.id, {
        action,
      });
    } catch (error) {
      console.error("Capture error:", error);
      if (value === "start") {
        // No content script on this page (e.g. chrome:// pages)
        setIsCapturing(false);
        chrome.storage.local.set({ isCapturing: false, capturingTabId: null });
        setTranscript("Error: Can't capture on this page. Refresh it or try another page.");
      }
    }
  }

  const clearTranscript = () => {
    setTranscript("");
    chrome.storage.local.remove("transcript");
  };

  const changeSettings = (changes) => {
    const newSettings = { ...settings, ...changes };
    setSettings(newSettings);
    chrome.storage.local.set({ settings: newSettings });
  };

  const changeDisplayMode = async (mode) => {
    if (mode === displayMode && mode === OWN_MODE) {
      return;
    }
    try {
      if (mode === "floating-top" && IS_SIDE_PANEL) {
        // The background script saves the mode and opens the popup
        await chrome.runtime.sendMessage({ action: "SWITCH_TO_POPUP" });
        window.close();
        return;
      }
      // Chrome only allows this directly after a click, so nothing goes before it
      if (mode === "fixed") {
        await chrome.sidePanel.open({ windowId: windowIdRef.current });
      }
      setDisplayMode(mode);
      await chrome.storage.local.set({ displayMode: mode });
      // Every mode has its own UI, so close the one we're leaving
      if (mode !== OWN_MODE) {
        window.close();
      }
    } catch (error) {
      console.error("Failed to change display mode:", error);
    }
  };

  if (IS_SETTINGS_FRAME) {
    return (
      <div className="container side-panel">
        <Settings settings={settings} onChange={changeSettings} />
      </div>
    );
  }

  return (
    <div className={`container ${IS_SIDE_PANEL ? "side-panel" : ""}`}>
      <div className="mode-toggle">
        {isSettingsOpen ? (
          <>
            <button
              type="button"
              onClick={() => setIsSettingsOpen(false)}
              className="back-button"
              aria-label="Back"
              title="Back"
            >
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M19 12H5M12 19l-7-7 7-7" />
              </svg>
            </button>
            <h2 className="settings-title">Settings</h2>
          </>
        ) : (
          <>
            {DISPLAY_MODES.map(({ id, label, description }) => (
              <button
                key={id}
                type="button"
                onClick={() => changeDisplayMode(id)}
                data-tooltip={description}
                className={`mode-button ${id === displayMode ? "active" : ""}`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              className="settings-button"
              aria-label="Settings"
              title="Settings"
            >
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-2.8 1.17V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-2.9-1.17l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 3.09 14H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.17-2.9l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 2.9 1.17l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 20.91 10H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => window.close()}
          className="close-button"
          aria-label="Close"
        >
          ×
        </button>
      </div>
      {isSettingsOpen ? (
        <Settings settings={settings} onChange={changeSettings} />
      ) : (
        <>
          <form className="capturing-form">
            <button
              type="button"
              onClick={() =>
                isNewClick() && handeMediaCapture(isCapturing ? "stop" : "start")
              }
              className={`button capture-button ${isCapturing ? "capturing" : ""}`}
            >
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {isCapturing ? (
                  <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
                ) : (
                  <>
                    <rect x="9" y="2" width="6" height="12" rx="3" />
                    <path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8" />
                  </>
                )}
              </svg>
              {isCapturing ? "Stop Capturing" : "Start Capturing"}
            </button>
          </form>
          <div className="transcript-display">
            <div className="transcript-header">
              <span className="transcript-title">Transcript:</span>
              <button
                type="button"
                onClick={clearTranscript}
                className="clear-button"
              >
                Clear
              </button>
            </div>
            {captureError && (
              <div className="capture-error">{captureError}</div>
            )}
            <div
              className={`transcript-text ${transcript ? "" : "empty"}`}
              ref={transcriptRef}
              onScroll={handleTranscriptScroll}
            >
              {transcript ? (
                <TranscriptLines
                  transcript={transcript}
                  settings={settings}
                  translations={translations}
                />
              ) : (
                <EmptyTranscript isCapturing={isCapturing} />
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default App;
