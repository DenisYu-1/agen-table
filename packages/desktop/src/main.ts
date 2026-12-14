import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AGENTABLE_STORE } from '@agentable/shared';
import { app, BrowserWindow, dialog, ipcMain, session, type OpenDialogOptions, type WebContents } from 'electron';
import { startAppServer } from './appServer.ts';

/** The window shows the app and nothing else: no leaving its Origin, no further windows. */
function confine(contents: WebContents, origin: string) {
  const refuseAway = (event: { url: string; preventDefault(): void }) => {
    if (new URL(event.url).origin !== origin) event.preventDefault();
  };
  contents.on('will-frame-navigate', refuseAway);
  contents.on('will-redirect', refuseAway);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

/** Electron grants what a page asks for unless told otherwise. The app needs the clipboard, for its own pages only. */
function limitPermissions(origin: string) {
  const allowed = (permission: string, asking: string) =>
    ['clipboard-read', 'clipboard-sanitized-write'].includes(permission) && URL.canParse(asking) && new URL(asking).origin === origin;
  session.defaultSession.setPermissionRequestHandler((_contents, permission, allow, { requestingUrl }) =>
    allow(allowed(permission, requestingUrl)),
  );
  session.defaultSession.setPermissionCheckHandler((_contents, permission, asking) => allowed(permission, asking));
}

/**
 * The native pickers preload.ts offers the page. The page gets a path and nothing else: what is in the file is
 * for the server to read.
 */
function offerPickers(window: BrowserWindow, origin: string) {
  const pick = (channel: string, properties: OpenDialogOptions['properties']) =>
    ipcMain.handle(channel, async (event) => {
      if (!event.senderFrame || new URL(event.senderFrame.url).origin !== origin) throw new Error('refused');
      const { canceled, filePaths } = await dialog.showOpenDialog(window, { properties });
      return canceled ? undefined : filePaths[0];
    });
  // Keys and certificates are often kept in hidden folders.
  pick('pick-file', ['openFile', 'showHiddenFiles']);
  pick('pick-folder', ['openDirectory']);
}

async function main() {
  // One app per profile: two would write the same files in the data folder. The first one comes forward.
  if (!app.requestSingleInstanceLock()) return app.quit();
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  // Closing the window quits, on macOS too: the server has no reason to outlive it.
  app.on('window-all-closed', () => app.quit());
  await app.whenReady();

  const homeDir = homedir();
  const dataDir = join(homeDir, '.agentable');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // The build puts the page next to this bundle (CommonJS, hence __dirname).
  const server = await startAppServer({ dataDir, homeDir, store: AGENTABLE_STORE, pageDir: join(__dirname, 'page') });
  app.once('will-quit', (event) => {
    event.preventDefault();
    // What the page sent as its window closed (the open consoles' text) may still be on its way.
    // exit() does not emit will-quit again.
    void new Promise((resolve) => setTimeout(resolve, 250))
      .then(() => server.close())
      .finally(() => app.exit());
  });

  const { origin } = new URL(server.url);
  limitPermissions(origin);
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    // Electron's defaults, spelled out because the page's safety rests on them.
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(__dirname, 'preload.cjs'),
    },
  });
  confine(window.webContents, origin);
  offerPickers(window, origin);
  // The page asks to stay while a transaction is open. Electron would just stay, without a word.
  window.webContents.on('will-prevent-unload', (event) => {
    const chosen = dialog.showMessageBoxSync(window, {
      type: 'warning',
      message: 'A transaction is open',
      detail: 'Leaving rolls it back: what was not committed is gone.',
      buttons: ['Roll back and leave', 'Stay'],
      defaultId: 1,
      cancelId: 1,
    });
    // Preventing the event is leaving after all.
    if (chosen === 0) event.preventDefault();
  });
  await window.loadURL(server.url);
}

main().catch((error: unknown) => {
  console.error(error);
  app.exit(1);
});
