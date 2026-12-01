import { parseConnectionUrl, type ParsedConnectionUrl } from '@agentable/shared/connectionUrl';
import { useId, useState } from 'react';
import { errorText } from '../api.ts';
import { ENGINE_INFO } from '../engines.ts';

const read = (text: string): { parsed?: ParsedConnectionUrl; problem?: string } => {
  if (!text.trim()) return {};
  try {
    return { parsed: parseConnectionUrl(text) };
  } catch (error) {
    return { problem: errorText(error) };
  }
};

/** Whom a password is for. */
const whom = ({ connection }: ParsedConnectionUrl) =>
  connection.engine === 'sqlite'
    ? ''
    : JSON.stringify([connection.engine, connection.host, connection.port, connection.user]);

function summary({ connection, password, unused }: ParsedConnectionUrl) {
  const name = ENGINE_INFO[connection.engine].name;
  const where =
    connection.engine === 'sqlite'
      ? `, file ${connection.file}`
      : ` on ${connection.host}:${connection.port}${connection.database ? `, database ${connection.database}` : ''}`;
  return [
    `Looks like ${name}${where}.`,
    password && 'The password is set aside, to be saved to the system keychain.',
    unused.length > 0 && `Not used: ${unused.join(', ')}.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** The design's "Connection URL" field. The password leaves what is shown once the URL is in. */
export function PasteUrl({ onContinue }: { onContinue: (parsed: ParsedConnectionUrl) => void }) {
  const id = useId();
  const [text, setText] = useState('');
  /** What was read before the password was taken out of the field. */
  const [held, setHeld] = useState<ParsedConnectionUrl>();
  /** What `value` says, together with the password already taken out of the field. */
  const understand = (value: string): ReturnType<typeof read> => {
    if (held && value === held.redacted) return { parsed: held };
    const { parsed, problem } = read(value);
    // The rest of the URL may be edited; the password stays only with the server and user it came with.
    if (held && parsed && !parsed.password && whom(parsed) === whom(held)) {
      return { parsed: { ...parsed, password: held.password } };
    }
    return { parsed, problem };
  };
  const { parsed, problem } = understand(text);

  const hide = (value: string) => {
    const found = understand(value).parsed;
    if (found && found.redacted !== value.trim()) {
      setHeld(found);
      setText(found.redacted);
    }
  };

  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (parsed) onContinue(parsed);
      }}
    >
      <label className="lbl" htmlFor={id}>
        Connection URL
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          className="input mono h-9!"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder="postgres://app@localhost:5432/billing?sslmode=require"
          aria-describedby={`${id}-hint`}
          value={text}
          onChange={(event) => {
            const { value } = event.target;
            setText(value);
            if (!value) setHeld(undefined);
            // A typed URL is left alone until the field is: its password may not be all there yet.
            const { inputType } = event.nativeEvent as InputEvent;
            if (inputType === 'insertFromPaste' || inputType === 'insertFromDrop') hide(value);
          }}
          onBlur={() => hide(text)}
        />
        <button type="submit" className="btn btn-primary h-9!" disabled={!parsed}>
          Continue
        </button>
      </div>
      <p id={`${id}-hint`} role="status" className="help m-0 wrap-anywhere">
        {parsed
          ? summary(parsed)
          : (problem ??
            'mysql://, mariadb://, postgres://, sqlite: and JDBC URLs. The password part is moved to the keychain.')}
      </p>
    </form>
  );
}
