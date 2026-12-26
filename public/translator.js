// Runs in a hidden extension page, because Chrome's on-device translator isn't
// available to the background script
const translators = new Map();

const getTranslator = (pair) => {
  const key = JSON.stringify(pair);
  if (!translators.has(key)) {
    const translator = window.Translator.create(pair);
    // Try again next time, e.g. once the language has been downloaded
    translator.catch(() => translators.delete(key));
    translators.set(key, translator);
  }
  return translators.get(key);
};

const translate = async ({ pair, texts }) => {
  if (!("Translator" in window)) {
    return { error: "Translation needs Chrome 138 or newer on a computer." };
  }
  try {
    // Creating a translator can wait forever on a download, so check first
    if ((await window.Translator.availability(pair)) !== "available") {
      return { error: "Open Settings to download the translation language." };
    }
    const translator = await getTranslator(pair);
    const results = [];
    for (const text of texts) {
      results.push(await translator.translate(text));
    }
    return { results };
  } catch (error) {
    console.error("Translation failed:", error);
    return { error: "Translation failed. Open Settings to try again." };
  }
};

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "TRANSLATE") {
    translate(request).then(sendResponse);
    return true;
  }
});
