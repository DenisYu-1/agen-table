/** All the page gets from Electron: native pickers (see main.ts). Data goes over HTTP (ADR 0001). */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('agentableDesktop', {
  pickFile: (): Promise<string | undefined> => ipcRenderer.invoke('pick-file'),
  pickFolder: (): Promise<string | undefined> => ipcRenderer.invoke('pick-folder'),
});
