import sax from 'sax';

export interface Element {
  name: string;
  attributes: Record<string, string>;
  children: Element[];
  /** What it holds besides elements. */
  text: string;
}

/**
 * Every element of an XML file, in the order they open. The file is untrusted: `sax` fetches nothing and
 * expands no entity a DTD declares, and `strictEntities` leaves only those of XML itself.
 */
export function parseXml(text: string, file: string): Element[] {
  // Its types do not tell of `strictEntities`.
  const parser = sax.parser(true, { strictEntities: true } as sax.SAXOptions);
  const all: Element[] = [];
  const open: Element[] = [];
  parser.onopentag = ({ name, attributes }) => {
    const element = { name, attributes: attributes as Record<string, string>, children: [], text: '' };
    open.at(-1)?.children.push(element);
    open.push(element);
    all.push(element);
  };
  parser.onclosetag = () => open.pop();
  parser.ontext = parser.oncdata = (part) => {
    const element = open.at(-1);
    if (element) element.text += part;
  };
  // The parser's own message quotes the file, which may hold a password.
  parser.onerror = () => {
    throw new Error(`${file} is not valid XML and was not read.`);
  };
  // Without the byte order mark.
  parser.write(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).close();
  return all;
}
