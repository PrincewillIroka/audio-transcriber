/*global chrome*/
import { useState, useEffect, useCallback } from "react";
import "./App.css";

function App() {
  const [isCapturing, setIsCapturing] = useState(false);
  const [transcript, setTranscript] = useState("");

  const getActiveTab = async () => {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    return tab;
  };

  // Load transcript from storage on mount
  useEffect(() => {
    const loadFromStorage = async () => {
      const chrome = window.chrome;
      if (chrome && chrome.storage) {
        const result = await chrome.storage.local.get(["transcript", "isCapturing"]);
        if (result.transcript) {
          setTranscript(result.transcript);
        }
        if (result.isCapturing !== undefined) {
          setIsCapturing(result.isCapturing);
        }
      }
    };

    loadFromStorage();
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
      };

      chrome.storage.onChanged.addListener(handleStorageChange);
      return () => chrome.storage.onChanged.removeListener(handleStorageChange);
    }
  }, []);

  const handleMessages = useCallback(async () => {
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
  }, []);

  useEffect(() => {
    handleMessages();
  }, [handleMessages]);

  async function handeMediaCapture(value) {
    try {
      const tab = await getActiveTab();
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
      chrome.storage.local.set({ isCapturing });
      chrome.tabs.sendMessage(tab.id, {
        action,
      });
    } catch (error) {
      console.error("Capture error:", error);
    }
  }

  const clearTranscript = () => {
    setTranscript("");
    chrome.storage.local.remove("transcript");
  };

  return (
    <div className="container">
      <h3 className="app-title">Audio Transcriber</h3>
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
      {transcript && (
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
          <p className="transcript-text">{transcript}</p>
        </div>
      )}
    </div>
  );
}

export default App;
