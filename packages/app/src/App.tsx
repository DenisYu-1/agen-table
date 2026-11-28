import { API_PATHS, TOKEN_HEADER, type AppInfo } from '@agentable/shared';
import { useEffect, useState } from 'react';

export function App({ token }: { token: string }) {
  const [text, setText] = useState('Connecting…');

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(API_PATHS.info, { headers: { [TOKEN_HEADER]: token } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const info = (await res.json()) as AppInfo;
        setText(`${info.name} ${info.version}`);
      } catch (error) {
        setText(`The server did not answer: ${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  }, [token]);

  return <p>{text}</p>;
}
