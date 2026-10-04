class CaptureAudio {
  constructor() {
    this.audioProcessor = null;
    this.handleEvents();
  }

  handleEvents() {
    chrome.runtime.onMessage.addListener(
      async (request, sender, sendResponse) => {
        if (request.action === "START_CAPTURE") {
          if (!this.audioProcessor) {
            try {
              const audioStream = await navigator.mediaDevices.getUserMedia({
                audio: true,
                video: false,
              });
              this.audioProcessor = new AudioProcessor(audioStream);
            } catch (error) {
              console.error("Get user permission failed:", error);
              chrome.runtime.sendMessage({ 
                transcript: "Error: Microphone access denied. Please allow microphone access." 
              });
              return;
            }
          }
          this.audioProcessor.startRecording();
        } else if (request.action === "STOP_CAPTURE") {
          if (this.audioProcessor) {
            this.audioProcessor.stopRecording();
          }
        }
      }
    );
  }
}

//Run class constructor
new CaptureAudio();

class AudioProcessor {
  constructor(audioStream) {
    this.audioStream = audioStream;
    this.mediaRecorder = null;
    this.audioChunks = [];
    this.isRecording = false;
    this.speechRecognition = null;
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
      const transcript = Array.from(event.results)
        .map((result) => result[0])
        .map((result) => result.transcript)
        .join("");

      this.processTranscript(transcript);
    };

    recognition.onerror = (event) => {
      console.error("Speech recognition error:", event.error);
    };

    return recognition;
  }

  startRecording() {
    if (!this.speechRecognition) {
      this.speechRecognition = this.initSpeechRecognition();
    }

    if (this.speechRecognition) {
      this.speechRecognition.start();
    }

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
    this.isRecording = true;
  }

  stopRecording() {
    if (this.speechRecognition) {
      this.speechRecognition.stop();
    }

    if (this.mediaRecorder && this.isRecording) {
      this.mediaRecorder.stop();
      this.isRecording = false;
    }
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
    // Save to storage so it persists when popup closes
    chrome.storage.local.set({ transcript });
    // Also send message for real-time updates when popup is open
    chrome.runtime.sendMessage({ transcript });
  }
}
