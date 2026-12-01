import { execFile, execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

export type PickKind = 'file' | 'folder';
export type Picker = (kind: PickKind) => Promise<string | undefined>;

/** The command that shows this OS's file dialog. Its arguments are constants: nothing from the page. */
function command(kind: PickKind): [string, string[]] {
  const folder = kind === 'folder';
  if (process.platform === 'darwin') {
    // Keys and certificates are often kept in hidden folders.
    const choose = folder ? 'choose folder' : 'choose file with invisibles';
    return ['osascript', ['-e', 'activate', '-e', `POSIX path of (${choose})`]];
  }
  if (process.platform === 'win32') {
    const [dialog, chosen] = folder ? ['FolderBrowserDialog', 'SelectedPath'] : ['OpenFileDialog', 'FileName'];
    const script =
      `Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ` +
      `$d = New-Object System.Windows.Forms.${dialog}; if ($d.ShowDialog() -eq 'OK') { $d.${chosen} }`;
    return ['powershell', ['-NoProfile', '-STA', '-Command', script]];
  }
  return ['zenity', ['--file-selection', ...(folder ? ['--directory'] : [])]];
}

/** The OS file dialog, opened by this machine's own process; `undefined` where there is none to open. */
export function nativePicker(): Picker | undefined {
  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    try {
      execFileSync('which', ['zenity'], { stdio: 'ignore' });
    } catch {
      return undefined;
    }
  }
  return (kind) =>
    new Promise((done, fail) => {
      execFile(...command(kind), (error, stdout, stderr) => {
        // Cancel: AppleScript's error -128, or zenity's exit 1.
        if (error && (process.platform === 'darwin' ? stderr.includes('-128') : error.code === 1)) return done(undefined);
        if (error) return fail(error);
        const path = stdout.replace(/\r?\n$/, '');
        done(path ? resolve(path) : undefined);
      });
    });
}
