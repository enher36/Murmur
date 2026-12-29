// Restricted DAV XML subset. No document declarations, user entities or processing instructions.
export interface XmlNode {
  name: string;
  text: string;
  children: XmlNode[];
}
function decode(s: string) {
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[\da-fA-F]{1,6});)/.test(s)) throw Error("BAD_ENTITY");
  return s.replace(/&([^;]+);/g, (_, k: string) => {
    if (k.startsWith("#"))
      return String.fromCodePoint(k[1] === "x" ? parseInt(k.slice(2), 16) : Number(k.slice(1)));
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[k];
  });
}
export function parseXml(xml: string) {
  const root: XmlNode = { name: "", text: "", children: [] },
    stack = [root],
    tags: string[] = [];
  if (/<!\s*(?:doctype|entity)/i.test(xml)) throw Error("UNSAFE_XML");
  const input = xml.trim().replace(/^<\?xml\s[^<>]*\?>/, "");
  const token =
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[a-zA-Z_][\w:.-]*(?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?>|[^<]+/gy;
  let count = 0;
  while (token.lastIndex < input.length) {
    const part = token.exec(input)?.[0];
    if (!part || ++count > 150000 || stack.length > 64) throw Error("BAD_XML");
    const current = stack.at(-1)!;
    if (part.startsWith("<!--")) continue;
    if (part.startsWith("<![CDATA[")) {
      current.text += part.slice(9, -3);
      continue;
    }
    if (!part.startsWith("<")) {
      current.text += decode(part);
      continue;
    }
    const tag = part.match(/^<\/?([\w:.-]+)/)![1];
    if (part.startsWith("</")) {
      if (tags.pop() !== tag) throw Error("BAD_XML");
      stack.pop();
      continue;
    }
    const node: XmlNode = { name: tag.split(":").pop()!.toLowerCase(), text: "", children: [] };
    current.children.push(node);
    if (!part.endsWith("/>")) {
      stack.push(node);
      tags.push(tag);
    }
  }
  if (tags.length || root.children.length !== 1 || root.text.trim()) throw Error("BAD_XML");
  return root.children[0];
}
