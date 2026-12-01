import type { ConnectAnswers, ConnectionInput, ConnectQuestions } from '@agentable/shared';
import { FilesDialog } from './FilesDialog.tsx';
import { HostKeyDialog } from './HostKeyDialog.tsx';
import { PasswordDialog } from './PasswordDialog.tsx';

interface Props {
  questions: ConnectQuestions;
  /** What is being connected to. */
  connection: ConnectionInput;
  /** What the user just gave: it is to be sent along with what was sent before. */
  onAnswer: (answers: ConnectAnswers) => void;
  /** The user gave up on a password or on files. */
  onCancel: () => void;
  /** The user would not accept the host key. */
  onDismissHostKey: () => void;
}

/** Asks what connecting needs to know: files to allow, a password, an SSH secret, or about a host key. */
export function ConnectQuestionDialogs({ questions, connection, onAnswer, onCancel, onDismissHostKey }: Props) {
  // SQLite asks nothing.
  if (connection.engine === 'sqlite') return null;
  const { filesToAllow, passwordNeeded, passwordApproval, sshSecretNeeded, sshSecretApproval, hostKey } = questions;
  return (
    <>
      {filesToAllow && (
        <FilesDialog
          filesToAllow={filesToAllow}
          connection={connection}
          onAllow={() => onAnswer({ allowFiles: filesToAllow.approval })}
          onCancel={onCancel}
        />
      )}
      {passwordNeeded && (
        <PasswordDialog
          // One dialog after the other: neither starts with what was typed into the one before.
          key="password"
          title={`Password for ${connection.user ? `${connection.user}@` : ''}${connection.host}`}
          why={passwordNeeded}
          // Empty is an answer too: not every account has a password.
          // What was asked for is to be asked for once: the server keeps it, if none is kept yet.
          onSubmit={(password) => onAnswer({ password, keep: true })}
          saved={
            passwordApproval === undefined
              ? undefined
              : {
                  label: 'Send the saved password',
                  onUse: () => onAnswer({ sendSaved: passwordApproval, keep: true }),
                }
          }
          onCancel={onCancel}
        />
      )}
      {sshSecretNeeded && (
        <PasswordDialog
          key="sshSecret"
          title={
            connection.sshAuth === 'key'
              ? `Passphrase for ${connection.sshKey}`
              : `SSH password for ${connection.sshUser}@${connection.sshHost}`
          }
          label={connection.sshAuth === 'key' ? 'Passphrase' : 'Password'}
          why={sshSecretNeeded}
          onSubmit={(sshSecret) => onAnswer({ sshSecret, keepSshSecret: true })}
          saved={
            sshSecretApproval === undefined
              ? undefined
              : {
                  label: connection.sshAuth === 'key' ? 'Use the saved passphrase' : 'Send the saved password',
                  onUse: () => onAnswer({ sendSavedSshSecret: sshSecretApproval, keepSshSecret: true }),
                }
          }
          onCancel={onCancel}
        />
      )}
      {hostKey && (
        <HostKeyDialog
          hostKey={hostKey}
          onTrust={() => onAnswer({ trustHostKey: hostKey.fingerprint })}
          onCancel={onDismissHostKey}
        />
      )}
    </>
  );
}
