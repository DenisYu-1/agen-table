import { autocompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { sql } from '@codemirror/lang-sql';
import { bracketMatching, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, highlightSpecialChars, keymap, lineNumbers } from '@codemirror/view';
import type { ConnectionRef, Engine } from '@agentable/shared';
import { delimiterAt, splitStatements, statementAt } from '@agentable/shared/sql';
import { tags } from '@lezer/highlight';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import type { FetchJson } from '../api.ts';
import { DIALECTS, schemaCompletion } from '../completion.ts';
import { formatChanges } from '../format.ts';

const colors = HighlightStyle.define([
  { tag: [tags.keyword, tags.typeName], color: 'var(--color-accent-800)', fontWeight: '600' },
  { tag: [tags.string, tags.number, tags.bool, tags.null], color: 'var(--color-accent-700)' },
  { tag: [tags.comment, tags.punctuation, tags.operator], color: 'var(--color-neutral-600)' },
]);

/** The design's editor. Its variables are the app's, so that it follows the theme. */
const look = EditorView.theme({
  '&': { height: '100%', fontSize: '12.5px', color: 'var(--color-text)', backgroundColor: 'var(--color-bg)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '20px' },
  '.cm-content': { padding: '10px 0', caretColor: 'var(--color-text)' },
  '.cm-gutters': { backgroundColor: 'var(--color-bg)', color: 'var(--color-neutral-500)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '44px', padding: '0 6px 0 4px' },
  '.cm-tooltip': {
    backgroundColor: 'var(--color-bg)',
    color: 'var(--color-text)',
    border: '1px solid var(--color-divider)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--font-mono)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--color-accent-700)',
    color: 'var(--color-bg)',
  },
});

/** What the editor knows of the Engine's SQL, and of what the Connection holds. */
function languageOf(engine: Engine, { fetchJson, connection }: Pick<Props, 'fetchJson' | 'connection'>) {
  const dialect = DIALECTS[engine];
  return [
    sql({ dialect, upperCaseKeywords: true }),
    dialect.language.data.of({ autocomplete: schemaCompletion(fetchJson, connection, engine) }),
  ];
}

/** What running means to run, and where it is in the editor's text. */
export interface ToRun {
  sql: string;
  from: number;
  /** What ends statements where it begins. */
  delimiter: string;
}

export interface SqlEditorHandle {
  /** The selection, or without one the statement under the cursor; none if there is no statement in it. */
  toRun(): ToRun | undefined;
  /** The whole text, selected or not. */
  text(): string;
  /** Puts the cursor there, and shows it. */
  goTo(position: number): void;
  /** Formats the statements the selection touches, or without one all of them. */
  format(): void;
}

interface Props {
  engine: Engine;
  /** Where the names to complete are asked: of the explorer's session of this Connection. */
  fetchJson: FetchJson;
  connection: ConnectionRef;
  initialText: string;
  /** Cmd/Ctrl+Enter was pressed. */
  onRun: () => void;
  /** The text is now this. */
  onChange?: (text: string) => void;
  ref?: Ref<SqlEditorHandle>;
}

/**
 * Types over a selection in the editor's stead. Left to the browser, Chromium tries to keep the highlighting of
 * what is replaced as an inline style, which the Desktop app's content security policy refuses and reports.
 */
const typeOver = EditorView.domEventHandlers({
  beforeinput(event, editor) {
    const { inputType, data } = event;
    if (inputType !== 'insertText' || !data || editor.composing || editor.state.selection.main.empty) return false;
    editor.dispatch(editor.state.replaceSelection(data), { userEvent: 'input.type', scrollIntoView: true });
    return true;
  },
});

function formatIn(editor: EditorView, engine: Engine) {
  const { from, to } = editor.state.selection.main;
  const changes = formatChanges(engine, editor.state.doc.toString(), from, to);
  // In one step, which undo takes back.
  if (changes.length) editor.dispatch({ changes, userEvent: 'input.format', scrollIntoView: true });
}

/**
 * CodeMirror, in a shadow root of its own: its styles are then adopted rather than added as a `<style>`
 * element, which the Desktop app's content security policy refuses, and no page style reaches into it.
 */
export function SqlEditor({ engine, fetchJson, connection, initialText, onRun, onChange, ref }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const language = useRef(new Compartment());
  // The editor is made once; it calls whatever is current.
  const calls = useRef({ onRun, onChange });
  useEffect(() => {
    calls.current = { onRun, onChange };
  });
  const first = useRef({ engine, fetchJson, connection, initialText });
  /** The Engine as it is now, for what the keyboard calls. */
  const dialect = useRef(engine);

  useEffect(() => {
    const root = host.current!.shadowRoot ?? host.current!.attachShadow({ mode: 'open' });
    const run = () => {
      calls.current.onRun();
      return true;
    };
    const format = () => {
      formatIn(view.current!, dialect.current);
      return true;
    };
    const editor = new EditorView({
      root,
      parent: root,
      state: EditorState.create({
        doc: first.current.initialText,
        extensions: [
          // Ahead of the default, which breaks the line.
          Prec.highest(keymap.of([{ key: 'Mod-Enter', run }])),
          keymap.of([{ key: 'Mod-Alt-l', run: format }]),
          autocompletion(),
          typeOver,
          keymap.of([...defaultKeymap, ...historyKeymap]),
          history(),
          lineNumbers(),
          highlightSpecialChars(),
          bracketMatching(),
          syntaxHighlighting(colors),
          language.current.of(languageOf(first.current.engine, first.current)),
          look,
          EditorView.contentAttributes.of({ 'aria-label': 'SQL' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) calls.current.onChange?.(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    editor.focus();
    return () => editor.destroy();
  }, []);

  useEffect(() => {
    dialect.current = engine;
    const effects = language.current.reconfigure(languageOf(engine, { fetchJson, connection }));
    view.current?.dispatch({ effects });
  }, [engine, fetchJson, connection]);

  useImperativeHandle(
    ref,
    () => ({
      toRun: () => {
        const { state } = view.current!;
        const text = state.doc.toString();
        const { from, to, empty, head } = state.selection.main;
        if (empty) {
          const found = statementAt(engine, text, head);
          return found && { sql: found.text, from: found.from, delimiter: found.delimiter };
        }
        const sql = text.slice(from, to);
        const delimiter = delimiterAt(engine, text.slice(0, from));
        return splitStatements(engine, sql, delimiter).length ? { sql, from, delimiter } : undefined;
      },
      text: () => view.current!.state.doc.toString(),
      goTo: (position) => {
        const editor = view.current!;
        const anchor = Math.min(position, editor.state.doc.length);
        editor.dispatch({ selection: { anchor }, scrollIntoView: true });
      },
      format: () => formatIn(view.current!, engine),
    }),
    [engine],
  );

  return <div ref={host} className="min-h-[110px] flex-1 overflow-hidden" />;
}
