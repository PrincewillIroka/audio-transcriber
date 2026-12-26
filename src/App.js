/*global chrome*/
import { useState, useEffect, useRef } from "react";
import "./App.css";

function App() {
  const [isCapturing, setIsCapturing] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [displayMode, setDisplayMode] = useState("fixed");
  const transcriptRef = useRef(null);

  // Keep the newest text in view
  useEffect(() => {
    transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
  }, [transcript]);

  // Load transcript from storage on mount
  useEffect(() => {
    const loadFromStorage = async () => {
      const chrome = window.chrome;
      if (chrome && chrome.storage) {
        const result = await chrome.storage.local.get(["transcript", "isCapturing", "displayMode"]);
        if (result.transcript) {
          setTranscript(result.transcript);
        }
        if (result.isCapturing !== undefined) {
          setIsCapturing(result.isCapturing);
        }
        if (result.displayMode) {
          setDisplayMode(result.displayMode);
          // Notify content script of initial display mode
          try {
            const [tab] = await chrome.tabs.query({
              active: true,
              currentWindow: true,
            });
            chrome.tabs.sendMessage(tab.id, {
              action: "SET_DISPLAY_MODE",
              mode: result.displayMode,
            });
          } catch (error) {
            console.error("Failed to set initial display mode:", error);
          }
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
        if (area === "local" && changes.isCapturing) {
          setIsCapturing(changes.isCapturing.newValue || false);
        }
        if (area === "local" && changes.displayMode) {
          setDisplayMode(changes.displayMode.newValue || "fixed");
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

  const toggleDisplayMode = async (mode) => {
    setDisplayMode(mode);
    chrome.storage.local.set({ displayMode: mode });

    // Send message to content script to apply display mode
    try {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      chrome.tabs.sendMessage(tab.id, {
        action: "SET_DISPLAY_MODE",
        mode,
      });
    } catch (error) {
      console.error("Failed to set display mode:", error);
    }
  };

  return (
    <div className="container">
      <h3 className="app-title">Audio Transcriber</h3>
      <div className="mode-toggle">
        <button
          type="button"
          onClick={() => toggleDisplayMode("fixed")}
          className={`mode-button ${displayMode === "fixed" ? "active" : ""}`}
        >
          Fixed
        </button>
        <button
          type="button"
          onClick={() => toggleDisplayMode("floating")}
          className={`mode-button ${displayMode === "floating" ? "active" : ""}`}
        >
          Floating
        </button>
      </div>
      <p className="mode-description">
        {displayMode === "fixed"
          ? "Fixed mode: Page shifts to make room for extension popup"
          : "Floating mode: Custom overlay panel - full height docked to right"}
      </p>
      <form className="capturing-form">
        <button
          type="button"
          onClick={() => handeMediaCapture("start")}
          disabled={isCapturing}
          className="button"
        >
          Start Capturing
        </button>
        <button
          type="button"
          onClick={() => handeMediaCapture("stop")}
          disabled={!isCapturing}
          className="button"
        >
          Stop Capturing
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
        <p className="transcript-text" ref={transcriptRef}>{transcript || "No transcript yet. Start capturing to begin."}</p>
      </div>
    </div>
  );
}

export default App;
