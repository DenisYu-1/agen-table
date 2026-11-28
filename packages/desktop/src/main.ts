import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AGENTABLE_STORE } from '@agentable/shared';
import { app, BrowserWindow, session, type WebContents } from 'electron';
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

/** Electron grants what a page asks for unless told otherwise, and the app needs none of it. */
function refusePermissions() {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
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
  refusePermissions();

  const homeDir = homedir();
  const dataDir = join(homeDir, '.agentable');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // The build puts the page next to this bundle (CommonJS, hence __dirname).
  const server = await startAppServer({ dataDir, homeDir, store: AGENTABLE_STORE, pageDir: join(__dirname, 'page') });
  app.once('will-quit', (event) => {
    event.preventDefault();
    // exit() does not emit will-quit again.
    void server.close().finally(() => app.exit());
  });

  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    // Electron's defaults, spelled out because the page's safety rests on them.
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  confine(window.webContents, new URL(server.url).origin);
  await window.loadURL(server.url);
}

main().catch((error: unknown) => {
  console.error(error);
  app.exit(1);
});
