// Site settings. Edit and commit - no build step needed.
window.MUSIA_CONFIG = {
  title: "MUSIA · English Story Illustration — Human Evaluation",

  // Google Apps Script web-app URL (see apps_script/README in the main README).
  // Leave empty to run in "offline" mode: ratings are kept in the browser and
  // annotators send you the CSV from the "Download CSV" button instead.
  appsScriptUrl: "https://script.google.com/macros/s/AKfycbz9b4nFtYh65iiUv-tzLRPDgck4krbOLJ0NLsA-bFrlnQpMS11mjOFHzLG-dBO1hnlA/exec",

  // Optional: restrict annotators to specific stories.
  // { "annotator name (lower-case)": ["eng_story_0006", "eng_story_0011", ...] }
  // Anyone not listed sees every story.
  assignments: {},

  // If a system submitted no images for a story, pre-fill all three scores with 1
  // (annotator can still change them).
  autoScoreMissing: true,
};
