// Pandoc's template language (doctemplates), enough of it to evaluate the
// partials of a Quarto Typst format extension (`typst-show.typ`, `page.typ`)
// in the browser: variables with fields and pipes, conditionals, loops with
// separators, partials and comments. Directives alone on a line take the
// line with them, as in Pandoc.
//
// Not supported: nesting (`$^$`), breakable spaces (`$~$`), and the pipes
// other than those in PIPES; an unknown pipe leaves the value unchanged.

export type TemplateValue = string | number | boolean | null | undefined | readonly TemplateValue[] | { readonly [key: string]: TemplateValue };

interface Variable {
  readonly path: readonly string[];
  readonly pipes: readonly string[];
}

type Node =
  | { readonly t: "text"; readonly s: string }
  | { readonly t: "var"; readonly v: Variable }
  | { readonly t: "if"; readonly branches: readonly { readonly cond: Variable; readonly body: readonly Node[] }[]; readonly otherwise: readonly Node[] }
  | { readonly t: "for"; readonly v: Variable; readonly body: readonly Node[]; readonly sep: readonly Node[] }
  | { readonly t: "partial"; readonly name: string; readonly v?: Variable; readonly sep?: string };

export class TemplateError extends Error {}

const VARIABLE = /^([A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)*)((?:\/[\w-]+(?:\s+(?:\d+|"[^"]*"))*)*)$/;

function parseVariable(text: string): Variable {
  const m = VARIABLE.exec(text.trim());
  if (!m) throw new TemplateError(`Not a template variable: ${text}`);
  return { path: (m[1] ?? "").split("."), pipes: (m[2] ?? "").split("/").filter(Boolean).map((p) => p.trim().split(/\s+/)[0] ?? "") };
}

interface Tag {
  readonly from: number;
  readonly to: number;
  readonly body: string;
}

/** Finds the next `$…$` or `${…}` tag at or after `from`; `$$` is a literal dollar. */
function nextTag(src: string, from: number): Tag | { literal: number } | undefined {
  const at = src.indexOf("$", from);
  if (at < 0) return undefined;
  if (src[at + 1] === "$") return { literal: at };
  if (src.startsWith("--", at + 1)) {
    const end = src.indexOf("\n", at);
    return { from: at, to: end < 0 ? src.length : end + 1, body: "--" };
  }
  if (src[at + 1] === "{") {
    const end = src.indexOf("}", at + 2);
    if (end < 0) throw new TemplateError("Unclosed ${ in template.");
    return { from: at, to: end + 1, body: src.slice(at + 2, end).trim() };
  }
  const end = src.indexOf("$", at + 1);
  if (end < 0) throw new TemplateError("Unclosed $ in template.");
  return { from: at, to: end + 1, body: src.slice(at + 1, end) };
}

const CONTROL = /^(if|elseif)\(([^)]*)\)$|^(else|endif|endfor|sep)$|^for\(([^)]*)\)$/;

/** Parses a template into nodes. */
export function parseTemplate(src: string): readonly Node[] {
  type Frame =
    | { kind: "root"; nodes: Node[] }
    | { kind: "if"; branches: { cond: Variable; body: Node[] }[]; otherwise: Node[] | null; nodes: Node[] }
    | { kind: "for"; v: Variable; body: Node[]; sep: Node[] | null; nodes: Node[] };
  const root: Frame = { kind: "root", nodes: [] };
  const stack: Frame[] = [root];
  const top = () => stack[stack.length - 1] as Frame;
  let text = "";
  const flush = () => {
    if (text) top().nodes.push({ t: "text", s: text });
    text = "";
  };
  let pos = 0;
  for (;;) {
    const tag = nextTag(src, pos);
    if (!tag) break;
    if ("literal" in tag) {
      text += `${src.slice(pos, tag.literal)}$`;
      pos = tag.literal + 2;
      continue;
    }
    let before = src.slice(pos, tag.from);
    let to = tag.to;
    if (tag.body === "--") {
      text += before;
      pos = to;
      continue;
    }
    const control = CONTROL.exec(tag.body);
    if (control) {
      // A directive alone on its line removes the line.
      const lead = src.slice(src.lastIndexOf("\n", tag.from - 1) + 1, tag.from);
      const rest = /^[ \t]*(\r?\n|$)/.exec(src.slice(to));
      if (/^[ \t]*$/.test(lead) && lead.length <= before.length && rest) {
        before = before.slice(0, before.length - lead.length);
        to += rest[0].length;
      }
      text += before;
      flush();
      pos = to;
      const [, ifWord, ifVar, word, forVar] = control;
      if (ifWord === "if") {
        const frame: Frame = { kind: "if", branches: [{ cond: parseVariable(ifVar ?? ""), body: [] }], otherwise: null, nodes: [] };
        frame.nodes = (frame.branches[0] as { body: Node[] }).body;
        stack.push(frame);
      } else if (ifWord === "elseif") {
        const frame = top();
        if (frame.kind !== "if" || frame.otherwise) throw new TemplateError("$elseif$ outside $if$.");
        const branch = { cond: parseVariable(ifVar ?? ""), body: [] as Node[] };
        frame.branches.push(branch);
        frame.nodes = branch.body;
      } else if (word === "else") {
        const frame = top();
        if (frame.kind !== "if" || frame.otherwise) throw new TemplateError("$else$ outside $if$.");
        frame.otherwise = [];
        frame.nodes = frame.otherwise;
      } else if (word === "endif") {
        const frame = stack.pop();
        if (!frame || frame.kind !== "if") throw new TemplateError("$endif$ without $if$.");
        top().nodes.push({ t: "if", branches: frame.branches, otherwise: frame.otherwise ?? [] });
      } else if (forVar !== undefined) {
        const frame: Frame = { kind: "for", v: parseVariable(forVar), body: [], sep: null, nodes: [] };
        frame.nodes = frame.body;
        stack.push(frame);
      } else if (word === "sep") {
        const frame = top();
        if (frame.kind !== "for" || frame.sep) throw new TemplateError("$sep$ outside $for$.");
        frame.sep = [];
        frame.nodes = frame.sep;
      } else if (word === "endfor") {
        const frame = stack.pop();
        if (!frame || frame.kind !== "for") throw new TemplateError("$endfor$ without $for$.");
        top().nodes.push({ t: "for", v: frame.v, body: frame.body, sep: frame.sep ?? [] });
      }
      continue;
    }
    text += before;
    flush();
    pos = to;
    // name() or var:name() or var:name()[sep]
    const partial = /^(?:([\w.-]+(?:\/[\w-]+)*):)?([\w.-]+)\(\)(?:\[([^\]]*)\])?$/.exec(tag.body.trim());
    if (partial) {
      top().nodes.push({ t: "partial", name: partial[2] ?? "", ...(partial[1] ? { v: parseVariable(partial[1]) } : {}), ...(partial[3] !== undefined ? { sep: partial[3] } : {}) });
      continue;
    }
    top().nodes.push({ t: "var", v: parseVariable(tag.body) });
  }
  text += src.slice(pos);
  flush();
  if (stack.length > 1) throw new TemplateError(`Unclosed $${top().kind}$ in template.`);
  return root.nodes;
}

type Pipe = (v: TemplateValue) => TemplateValue;

const asList = (v: TemplateValue): readonly TemplateValue[] => (Array.isArray(v) ? v : v === undefined || v === null || v === false ? [] : [v as TemplateValue]);

const PIPES: Readonly<Record<string, Pipe>> = {
  pairs: (v) => {
    if (Array.isArray(v)) return v.map((value, i) => ({ key: String(i + 1), value }));
    if (v && typeof v === "object") return Object.entries(v).map(([key, value]) => ({ key, value }));
    return [];
  },
  first: (v) => asList(v)[0],
  last: (v) => asList(v)[asList(v).length - 1],
  rest: (v) => asList(v).slice(1),
  allbutlast: (v) => asList(v).slice(0, -1),
  reverse: (v) => (Array.isArray(v) ? [...v].reverse() : typeof v === "string" ? [...v].reverse().join("") : v),
  length: (v) => (Array.isArray(v) ? v.length : typeof v === "string" ? [...v].length : v && typeof v === "object" ? Object.keys(v).length : 0),
  uppercase: (v) => (typeof v === "string" ? v.toUpperCase() : v),
  lowercase: (v) => (typeof v === "string" ? v.toLowerCase() : v),
  chomp: (v) => (typeof v === "string" ? v.replace(/\n+$/, "") : v),
  nowrap: (v) => v,
  alpha: (v) => (typeof v === "number" || /^\d+$/.test(String(v)) ? String.fromCharCode(96 + (Number(v) % 26 || 26)) : v),
};

/** Pandoc's truthiness: non-empty text, a non-empty list, any number or map, true. */
export function truthy(v: TemplateValue): boolean {
  if (v === undefined || v === null || v === false) return false;
  if (v === true || typeof v === "number") return true;
  if (typeof v === "string") return v !== "";
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

function render(v: TemplateValue): string {
  if (v === undefined || v === null || v === false) return "";
  if (v === true) return "true";
  if (typeof v === "number" || typeof v === "string") return String(v);
  if (Array.isArray(v)) return v.map(render).join("");
  return "true";
}

export interface TemplateContext {
  readonly variables: { readonly [key: string]: TemplateValue };
  /** A partial's text by name (`typst-template.typ`), or undefined when there is none. */
  readonly partial?: (name: string) => string | undefined;
}

/** Evaluates a template against variables. */
export function renderTemplate(src: string, context: TemplateContext): string {
  return evaluate(parseTemplate(src), context, [], 0);
}

type Scope = readonly { readonly name: string; readonly value: TemplateValue }[];

function lookup(v: Variable, context: TemplateContext, scope: Scope): TemplateValue {
  const [head = "", ...fields] = v.path;
  let value: TemplateValue;
  const bound = [...scope].reverse().find((b) => b.name === head || head === "it");
  if (bound) value = bound.value;
  else value = context.variables[head];
  for (const f of fields) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      value = Array.isArray(value) && value.length === 1 && value[0] && typeof value[0] === "object" ? (value[0] as Record<string, TemplateValue>)[f] : undefined;
      continue;
    }
    value = (value as Record<string, TemplateValue>)[f];
  }
  for (const pipe of v.pipes) value = PIPES[pipe]?.(value) ?? value;
  return value;
}

function evaluate(nodes: readonly Node[], context: TemplateContext, scope: Scope, depth: number): string {
  if (depth > 20) throw new TemplateError("Template partials nest too deeply.");
  let out = "";
  for (const node of nodes) {
    switch (node.t) {
      case "text":
        out += node.s;
        break;
      case "var":
        out += render(lookup(node.v, context, scope));
        break;
      case "if": {
        const branch = node.branches.find((b) => truthy(lookup(b.cond, context, scope)));
        out += evaluate(branch ? branch.body : node.otherwise, context, scope, depth);
        break;
      }
      case "for": {
        const value = lookup(node.v, context, scope);
        // A map iterates once, as itself; anything else falsy not at all.
        const items = Array.isArray(value) ? value : truthy(value) ? [value] : [];
        const name = node.v.path[node.v.path.length - 1] ?? "it";
        items.forEach((item, i) => {
          out += evaluate(node.body, context, [...scope, { name, value: item }], depth);
          if (i < items.length - 1) out += evaluate(node.sep, context, scope, depth);
        });
        break;
      }
      case "partial": {
        const text = context.partial?.(node.name) ?? context.partial?.(`${node.name}`);
        if (text === undefined) throw new TemplateError(`Template partial ${node.name} not found.`);
        const parsed = parseTemplate(text);
        if (!node.v) {
          out += evaluate(parsed, context, scope, depth + 1).replace(/\n$/, "");
          break;
        }
        const value = lookup(node.v, context, scope);
        const items = Array.isArray(value) ? value : truthy(value) ? [value] : [];
        out += items.map((item) => evaluate(parsed, context, [...scope, { name: "it", value: item }], depth + 1).replace(/\n$/, "")).join(node.sep ?? "");
        break;
      }
    }
  }
  return out;
}
