import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { MariaSQL, MySQL, PostgreSQL, SQLite, sql, type SQLDialect } from '@codemirror/lang-sql';
import { bracketMatching, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, highlightSpecialChars, keymap, lineNumbers } from '@codemirror/view';
import type { Engine } from '@agentable/shared';
import { tags } from '@lezer/highlight';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';

const DIALECTS: Record<Engine, SQLDialect> = { mysql: MySQL, mariadb: MariaSQL, postgresql: PostgreSQL, sqlite: SQLite };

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
});

export interface SqlEditorHandle {
  /** What running means to run: the selection, or without one the whole text. */
  sql(): string;
  /** The whole text, selected or not. */
  text(): string;
}

interface Props {
  engine: Engine;
  initialText: string;
  /** Cmd/Ctrl+Enter was pressed. */
  onRun: () => void;
  /** The text is now this. */
  onChange?: (text: string) => void;
  ref?: Ref<SqlEditorHandle>;
}

/**
 * CodeMirror, in a shadow root of its own: its styles are then adopted rather than added as a `<style>`
 * element, which the Desktop app's content security policy refuses, and no page style reaches into it.
 */
export function SqlEditor({ engine, initialText, onRun, onChange, ref }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const language = useRef(new Compartment());
  // The editor is made once; it calls whatever is current.
  const calls = useRef({ onRun, onChange });
  useEffect(() => {
    calls.current = { onRun, onChange };
  });
  const first = useRef({ engine, initialText });

  useEffect(() => {
    const root = host.current!.shadowRoot ?? host.current!.attachShadow({ mode: 'open' });
    const run = () => {
      calls.current.onRun();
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
          keymap.of([...defaultKeymap, ...historyKeymap]),
          history(),
          lineNumbers(),
          highlightSpecialChars(),
          bracketMatching(),
          syntaxHighlighting(colors),
          language.current.of(sql({ dialect: DIALECTS[first.current.engine] })),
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
    view.current?.dispatch({ effects: language.current.reconfigure(sql({ dialect: DIALECTS[engine] })) });
  }, [engine]);

  useImperativeHandle(
    ref,
    () => ({
      sql: () => {
        const { state } = view.current!;
        const { from, to, empty } = state.selection.main;
        return empty ? state.doc.toString() : state.sliceDoc(from, to);
      },
      text: () => view.current!.state.doc.toString(),
    }),
    [],
  );

  return <div ref={host} className="min-h-[110px] flex-1 overflow-hidden" />;
}
