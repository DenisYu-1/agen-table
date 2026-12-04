// Loaded with NODE_OPTIONS=--require into the Electron main process of a test: a native message box cannot be
// clicked from a test, so it answers in its place. AGENTABLE_E2E_ANSWERS: the buttons chosen, in turn (comma
// separated indexes; then the default). Each box asked is appended to AGENTABLE_E2E_ASKED as a line of JSON.
const { appendFileSync } = require('node:fs');

const answers = (process.env.AGENTABLE_E2E_ANSWERS ?? '').split(',').filter(Boolean).map(Number);
// Electron's own `electron` module is there once its startup is done, after this file. Processes the app starts
// (SQLite's, as plain Node) get this file too, and have no dialogs.
if (process.type === 'browser') setImmediate(() => {
  const { dialog } = require('electron');
  dialog.showMessageBox = async (...args) => {
    const options = args.length > 1 ? args[1] : args[0];
    // The signal is not shown: JSON leaves out what is undefined.
    appendFileSync(process.env.AGENTABLE_E2E_ASKED, `${JSON.stringify({ ...options, signal: undefined })}\n`);
    return { response: answers.shift() ?? options.defaultId ?? 0, checkboxChecked: false };
  };
});
