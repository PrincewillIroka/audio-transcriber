// Used by the popup, the in-page panel and the background script
globalThis.AudioTranscriber = (() => {
  const DEFAULT_DISPLAY_MODE = "fixed";

  const DEFAULT_SETTINGS = {
    examMode: true,
    translate: false,
    spokenLanguage: "en-US",
    targetLanguage: "es",
    silenceMinutes: 15,
  };

  // 0 means never stop because of silence
  const SILENCE_MINUTES = [1, 2, 5, 15, 30, 0];

  // speech: code for speech recognition, translate: code for Chrome's translator
  const LANGUAGES = [
    { name: "Arabic", speech: "ar-EG", translate: "ar" },
    { name: "Bengali", speech: "bn-BD", translate: "bn" },
    { name: "Chinese (Simplified)", speech: "zh-CN", translate: "zh" },
    { name: "Chinese (Traditional)", speech: "zh-TW", translate: "zh-Hant" },
    { name: "Dutch", speech: "nl-NL", translate: "nl" },
    { name: "English", speech: "en-US", translate: "en" },
    { name: "French", speech: "fr-FR", translate: "fr" },
    { name: "German", speech: "de-DE", translate: "de" },
    { name: "Greek", speech: "el-GR", translate: "el" },
    { name: "Hindi", speech: "hi-IN", translate: "hi" },
    { name: "Indonesian", speech: "id-ID", translate: "id" },
    { name: "Italian", speech: "it-IT", translate: "it" },
    { name: "Japanese", speech: "ja-JP", translate: "ja" },
    { name: "Korean", speech: "ko-KR", translate: "ko" },
    { name: "Polish", speech: "pl-PL", translate: "pl" },
    { name: "Portuguese", speech: "pt-BR", translate: "pt" },
    { name: "Romanian", speech: "ro-RO", translate: "ro" },
    { name: "Russian", speech: "ru-RU", translate: "ru" },
    { name: "Spanish", speech: "es-ES", translate: "es" },
    { name: "Swedish", speech: "sv-SE", translate: "sv" },
    { name: "Thai", speech: "th-TH", translate: "th" },
    { name: "Turkish", speech: "tr-TR", translate: "tr" },
    { name: "Ukrainian", speech: "uk-UA", translate: "uk" },
    { name: "Vietnamese", speech: "vi-VN", translate: "vi" },
  ];

  const withDefaults = (settings) => ({ ...DEFAULT_SETTINGS, ...settings });

  const getLanguagePair = ({ spokenLanguage, targetLanguage }) => ({
    sourceLanguage: LANGUAGES.find(({ speech }) => speech === spokenLanguage)
      .translate,
    targetLanguage,
  });

  const getPairKey = (settings) =>
    Object.values(getLanguagePair(settings)).join(">");

  // The saved transcript has one phrase per line, and a blank line between
  // capture sessions. A line that starts with a line separator character is a
  // new speaker.
  const PHRASE_BREAK = "\n";
  const SPEAKER_BREAK = "\n\u2028";
  const SESSION_BREAK = "\n\n";

  const toPhrases = (text) =>
    text
      .split(PHRASE_BREAK)
      .map((phrase) => phrase.trim())
      .filter(Boolean);

  // A letter on its own, such as "A", "b." or "option C"
  const OPTION_LETTER = /(^|\s)(option\s+)?([a-d])[.):,]?(?=\s|$)/gi;

  // "a" is also a word, so work out which one starts the options
  const pickFirstOption = (candidates, second, text) => {
    const clear = candidates.filter(({ isClear }) => isClear);
    if (second.isClear && clear.length) {
      return clear.at(-1);
    }
    const capitals = candidates.filter(
      ({ isCapital, startsPhrase }) => isCapital && !startsPhrase
    );
    if (capitals.length) {
      return capitals.at(-1);
    }
    // "a a dog": the first is the option, the second is the word
    return (
      candidates.find(({ end }) => /^\s+(a|an|the)\s/i.test(text.slice(end))) ||
      candidates.at(-1)
    );
  };

  // Finds runs of A, B, C, D. Needs three letters, or A and B both said clearly,
  // so ordinary sentences like "a good plan b" are left alone.
  const findQuestions = (text) => {
    const letters = [...text.matchAll(OPTION_LETTER)].map((match) => {
      const startsPhrase = ["", PHRASE_BREAK, "\u2028"].includes(match[1]);
      return {
        letter: match[3].toUpperCase(),
        isCapital: match[3] !== match[3].toLowerCase(),
        start: match.index + match[1].length,
        end: match.index + match[0].length,
        startsPhrase,
        isClear: startsPhrase || Boolean(match[2]),
      };
    });

    const questions = [];
    let from = 0;
    for (let i = 0; i < letters.length; i++) {
      const candidates = letters
        .slice(from, i)
        .filter(({ letter }) => letter === "A");
      if (letters[i].letter !== "B" || !candidates.length) {
        continue;
      }
      const first = pickFirstOption(candidates, letters[i], text);
      const options = [first, letters[i]];
      let last = i;
      for (const wanted of ["C", "D"]) {
        const next = letters.findIndex(
          ({ letter }, index) =>
            index > last && (letter === wanted || letter === "B")
        );
        if (next === -1 || letters[next].letter !== wanted) {
          break;
        }
        options.push(letters[next]);
        last = next;
      }
      if (options.length > 2 || (first.isClear && letters[i].isClear)) {
        questions.push(options);
        from = last + 1;
        i = last;
      }
    }
    return questions;
  };

  const toExamLines = (session) => {
    const lines = [];
    const addPhrases = (text) =>
      toPhrases(text).forEach((phrase) => lines.push({ text: phrase }));

    let position = 0;
    const questions = findQuestions(session);
    questions.forEach((options, questionIndex) => {
      addPhrases(session.slice(position, options[0].start));
      options.forEach(({ letter, end }, index) => {
        const isLast = index === options.length - 1;
        const nextStart = isLast
          ? questions[questionIndex + 1]?.[0].start ?? session.length
          : options[index + 1].start;
        const phrases = toPhrases(session.slice(end, nextStart));
        // After the last option, only its own phrase belongs to it
        const own = isLast ? phrases.splice(0, 1) : phrases.splice(0);
        lines.push({ label: `${letter}.`, text: own.join(" ") });
        phrases.forEach((phrase) => lines.push({ text: phrase }));
        position = nextStart;
      });
    });
    addPhrases(session.slice(position));
    return lines;
  };

  // Turns the saved transcript into the lines to show: [{ label?, text }]
  const toLines = (transcript, { examMode, translate }) =>
    (transcript || "").split(SESSION_BREAK).flatMap((session) => {
      if (examMode) {
        return toExamLines(session);
      }
      return session.split(SPEAKER_BREAK).flatMap((turn) => {
        const phrases = toPhrases(turn);
        return (
          translate || !phrases.length ? phrases : [phrases.join(" ")]
        ).map((text) => ({ text }));
      });
    });

  const getWords = (text, language) =>
    [...new Intl.Segmenter(language, { granularity: "word" }).segment(text)].filter(
      ({ isWordLike }) => isWordLike
    );

  const countWords = (results, language) =>
    results.reduce((sum, text) => sum + getWords(text, language).length, 0);

  // Joins speech recognition results into phrases. speakerChanges are the number
  // of words heard before each change of speaker, and skip is how many results
  // to leave out.
  const joinResults = (results, speakerChanges, language, skip = 0) => {
    let wordCount = 0;
    const ends = results.map((text) => (wordCount += countWords([text], language)));
    // Results usually end where someone stops talking, and the word count is a
    // little approximate, so prefer the end of a result that's very close
    const changes = new Set(
      speakerChanges.map(
        (change) =>
          [0, ...ends.slice(0, -1)]
            .filter((end) => Math.abs(end - change) <= 2)
            .sort((a, b) => Math.abs(a - change) - Math.abs(b - change))[0] ??
          change
      )
    );

    const pieces = []; // [separator, text]
    results.forEach((text, index) => {
      if (index < skip) {
        return;
      }
      const start = index ? ends[index - 1] : 0;
      const cuts = getWords(text, language)
        .map(({ index: position }, word) => ({ position, word: start + word }))
        .slice(1)
        .filter(({ word }) => changes.has(word))
        .map(({ position }) => position);
      [0, ...cuts].forEach((from, piece) => {
        const isNewSpeaker = piece > 0 || changes.has(start);
        pieces.push([
          isNewSpeaker ? SPEAKER_BREAK : PHRASE_BREAK,
          text.slice(from, cuts[piece]).trim(),
        ]);
      });
    });
    return pieces
      .filter(([, text]) => text)
      .map(([separator, text], index) => (index ? separator : "") + text)
      .join("");
  };

  // Start and Stop are the same button, so a double-click would undo itself.
  // Returns a function that says whether a click should count.
  const createClickGuard = () => {
    let lastClickAt = 0;
    return () => {
      if (Date.now() - lastClickAt < 500) {
        return false;
      }
      lastClickAt = Date.now();
      return true;
    };
  };

  const getTranslations = (settings, saved) =>
    settings.translate && saved?.pair === getPairKey(settings)
      ? saved
      : { items: {} };

  return {
    DEFAULT_DISPLAY_MODE,
    LANGUAGES,
    SILENCE_MINUTES,
    PHRASE_BREAK,
    SPEAKER_BREAK,
    SESSION_BREAK,
    countWords,
    joinResults,
    withDefaults,
    getLanguagePair,
    getPairKey,
    createClickGuard,
    getTranslations,
    toLines,
  };
})();
