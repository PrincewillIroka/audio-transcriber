/*global chrome*/
import { useState, useEffect } from "react";

const { LANGUAGES, getLanguagePair } = window.AudioTranscriber;

const Toggle = ({ label, hint, checked, onChange }) => (
  <label className="setting-row">
    <span>
      <span className="setting-label">{label}</span>
      <span className="setting-hint">{hint}</span>
    </span>
    <input
      type="checkbox"
      role="switch"
      className="switch"
      checked={checked}
      onChange={(event) => onChange(event.target.checked)}
    />
  </label>
);

const LanguageSelect = ({ label, value, valueKey, onChange }) => (
  <label className="setting-row">
    <span className="setting-label">{label}</span>
    <select
      className="setting-select"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {LANGUAGES.map((language) => (
        <option key={language[valueKey]} value={language[valueKey]}>
          {language.name}
        </option>
      ))}
    </select>
  </label>
);

function Settings({ settings, onChange }) {
  const [status, setStatus] = useState({});
  const { translate } = settings;
  const { sourceLanguage, targetLanguage } = getLanguagePair(settings);

  // Show whether the chosen languages are ready to use
  useEffect(() => {
    let isCurrent = true;
    const checkLanguages = async () => {
      if (!translate) {
        return {};
      }
      if (sourceLanguage === targetLanguage) {
        return { message: "Choose a language different from the spoken one." };
      }
      if (!("Translator" in window)) {
        return { message: "Translation needs Chrome 138 or newer on a computer." };
      }
      const availability = await window.Translator.availability({
        sourceLanguage,
        targetLanguage,
      });
      if (availability === "available") {
        return { message: "Ready. Translation happens on your device." };
      }
      if (availability === "unavailable") {
        return { message: "Chrome can't translate between these languages." };
      }
      return {
        message: "Chrome needs to download this language once.",
        canDownload: true,
      };
    };
    checkLanguages().then((result) => isCurrent && setStatus(result));
    return () => {
      isCurrent = false;
    };
  }, [translate, sourceLanguage, targetLanguage]);

  // Chrome only allows the download right after a click
  const downloadLanguage = async () => {
    setStatus({ message: "Downloading… keep this open." });
    try {
      const translator = await window.Translator.create({
        sourceLanguage,
        targetLanguage,
        monitor: (monitor) =>
          monitor.addEventListener("downloadprogress", ({ loaded }) =>
            setStatus({
              message: `Downloading… ${Math.round(loaded * 100)}%. Keep this open.`,
            })
          ),
      });
      translator.destroy();
      setStatus({ message: "Ready. Translation happens on your device." });
      chrome.runtime.sendMessage({ action: "LANGUAGE_READY" });
    } catch (error) {
      console.error("Language download failed:", error);
      setStatus({ message: "The download failed. Try again.", canDownload: true });
    }
  };

  return (
    <div className="settings">
      <Toggle
        label="Exam mode"
        hint="Put answer options A, B, C and D on their own lines"
        checked={settings.examMode}
        onChange={(examMode) => onChange({ examMode })}
      />
      <LanguageSelect
        label="Spoken language"
        value={settings.spokenLanguage}
        valueKey="speech"
        onChange={(spokenLanguage) => onChange({ spokenLanguage })}
      />
      <p className="setting-hint">
        A new spoken language applies the next time you start capturing.
      </p>
      <Toggle
        label="Show translation"
        hint="Below each sentence"
        checked={translate}
        onChange={(value) => onChange({ translate: value })}
      />
      {translate && (
        <>
          <LanguageSelect
            label="Translate to"
            value={settings.targetLanguage}
            valueKey="translate"
            onChange={(value) => onChange({ targetLanguage: value })}
          />
          <p className="setting-hint" role="status">
            {status.message}
          </p>
          {status.canDownload && (
            <button type="button" className="button" onClick={downloadLanguage}>
              Download language
            </button>
          )}
        </>
      )}
    </div>
  );
}

export default Settings;
