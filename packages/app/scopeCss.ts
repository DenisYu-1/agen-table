/** The parts of PostCSS's nodes used here; PostCSS itself comes with Vite. */
interface Declaration {
  prop: string;
  value: string;
  parent?: { type: string; name?: string };
}
interface Root {
  walkDecls(visit: (decl: Declaration) => void): void;
  walkAtRules(name: string, visit: (rule: { params: string }) => void): void;
  walkRules(visit: (rule: { selector: string }) => void): void;
}

const tailwindVariables = (text: string) => text.replaceAll('--tw-', '--agentable-tw-');

/**
 * Keeps the names that CSS makes global from meeting a host page's: font families get an `Agentable `
 * prefix, Tailwind's variables get their own names, and its fallback defaults for them stay inside the root.
 */
export const scopeCss = {
  postcssPlugin: 'agentable-scope',
  OnceExit(root: Root) {
    root.walkDecls((decl) => {
      if (decl.parent?.type === 'atrule' && decl.parent.name === 'font-face' && decl.prop === 'font-family') {
        decl.value = decl.value.replace(/^(['"]?)/, '$1Agentable ');
      }
      decl.prop = tailwindVariables(decl.prop);
      decl.value = tailwindVariables(decl.value);
    });
    root.walkAtRules('property', (rule) => void (rule.params = tailwindVariables(rule.params)));
    root.walkRules((rule) => {
      if (/^\*,/.test(rule.selector)) {
        rule.selector = '.agentable, .agentable *, .agentable ::before, .agentable ::after, .agentable ::backdrop';
      }
    });
  },
};
