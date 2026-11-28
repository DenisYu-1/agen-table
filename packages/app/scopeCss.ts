/** The parts of PostCSS's nodes used here; PostCSS itself comes with Vite. */
interface Declaration {
  prop: string;
  value: string;
  parent?: { type: string; name?: string };
}
interface AtRule {
  params: string;
  /** Undefined for a statement such as `@layer a, b;`. */
  nodes?: unknown[];
  // `never`, so that PostCSS's own node type fits this one.
  replaceWith(nodes: never): void;
  remove(): void;
}
interface Root {
  walkDecls(visit: (decl: Declaration) => void): void;
  walkAtRules(name: string, visit: (rule: AtRule) => void): void;
  walkRules(visit: (rule: { selector: string }) => void): void;
}

const tailwindVariables = (text: string) => text.replaceAll('--tw-', '--agentable-tw-');

/** What Tailwind puts its fallback defaults on, and nothing a stylesheet of ours would say. */
const TAILWIND_FALLBACK = '*,:before,:after,:backdrop';

/**
 * Keeps the names that CSS makes global from meeting a host page's: font families get an `Agentable `
 * prefix, Tailwind's variables get their own names, and its fallback defaults for them stay inside the root.
 * Cascade layers are unwrapped (see src/styles.css): Tailwind adds some of its own.
 */
export const scopeCss = {
  postcssPlugin: 'agentable-scope',
  OnceExit(root: Root) {
    root.walkAtRules('layer', (rule) => (rule.nodes ? rule.replaceWith(rule.nodes as never) : rule.remove()));
    root.walkDecls((decl) => {
      if (decl.parent?.type === 'atrule' && decl.parent.name === 'font-face' && decl.prop === 'font-family') {
        decl.value = decl.value.replace(/^(['"]?)/, '$1Agentable ');
      }
      decl.prop = tailwindVariables(decl.prop);
      decl.value = tailwindVariables(decl.value);
    });
    root.walkAtRules('property', (rule) => void (rule.params = tailwindVariables(rule.params)));
    root.walkRules((rule) => {
      if (rule.selector.replace(/\s/g, '').replace(/::/g, ':') === TAILWIND_FALLBACK) {
        rule.selector = '.agentable, .agentable *, .agentable ::before, .agentable ::after, .agentable ::backdrop';
      }
    });
  },
};
