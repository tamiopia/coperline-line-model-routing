/**
 * A deliberately small YAML subset parser.
 *
 * Why this exists: `policy/policy.yaml` is the single source of truth
 * (policy and code must match; policy/policy.yaml is the single source of truth (rule 8)) and must be read at runtime, but adding a third-party YAML
 * package needs the owner's approval first (never install a third-party package without the owner's approval (rule 9)). The policy file is
 * ours, so a strict reader for the subset it uses is enough.
 *
 * The important design choice: anything outside the subset THROWS rather than
 * being guessed at. A policy file that silently half-parses would mean the
 * running router disagrees with the document a reviewer reads, which is the
 * exact failure policy and code must match; policy/policy.yaml is the single source of truth (rule 8) exists to prevent.
 *
 * Supported: nested block mappings, block sequences (`- x` and `- k: v`),
 * comments, blank lines, and scalars (double/single-quoted strings, unquoted
 * strings, integers, floats, booleans, null).
 *
 * Rejected, loudly: tabs, flow collections (`[]`/`{}`), anchors/aliases
 * (`&`/`*`), multi-line scalars (`|`/`>`), and documents with inconsistent
 * indentation.
 */

export type YamlValue = string | number | boolean | null | YamlValue[] | { [k: string]: YamlValue };

interface Line {
	indent: number;
	text: string;
	lineNo: number;
}

/** Remove a trailing `# comment`, respecting quoted strings. */
function stripComment(raw: string): string {
	let inSingle = false;
	let inDouble = false;
	for (let i = 0; i < raw.length; i++) {
		const c = raw[i];
		if (c === "'" && !inDouble) inSingle = !inSingle;
		else if (c === '"' && !inSingle) inDouble = !inDouble;
		else if (c === "#" && !inSingle && !inDouble) {
			// Only a comment when at line start or preceded by whitespace.
			if (i === 0 || /\s/.test(raw[i - 1])) return raw.slice(0, i);
		}
	}
	return raw;
}

function scan(src: string): Line[] {
	const out: Line[] = [];
	const rawLines = src.split(/\r?\n/);
	for (let i = 0; i < rawLines.length; i++) {
		const raw = rawLines[i];
		const lineNo = i + 1;
		if (raw.includes("\t")) {
			throw new Error(`yaml: tab indentation is not supported (line ${lineNo})`);
		}
		const noComment = stripComment(raw);
		if (noComment.trim() === "") continue;
		const indent = noComment.length - noComment.trimStart().length;
		out.push({ indent, text: noComment.trim(), lineNo });
	}
	return out;
}

function parseScalar(text: string, lineNo: number): YamlValue {
	if (text === "") return null;
	const first = text[0];
	if (first === "[" || first === "{") {
		throw new Error(`yaml: flow collections are not supported (line ${lineNo})`);
	}
	if (first === "&" || first === "*") {
		throw new Error(`yaml: anchors and aliases are not supported (line ${lineNo})`);
	}
	if (first === "|" || first === ">") {
		throw new Error(`yaml: multi-line scalars are not supported (line ${lineNo})`);
	}
	if (first === '"' && text.endsWith('"') && text.length >= 2) {
		return text.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
	}
	if (first === "'" && text.endsWith("'") && text.length >= 2) {
		return text.slice(1, -1).replace(/''/g, "'");
	}
	if (text === "true") return true;
	if (text === "false") return false;
	if (text === "null" || text === "~") return null;
	if (/^-?\d+$/.test(text)) return Number.parseInt(text, 10);
	if (/^-?(\d+\.\d*|\.\d+|\d+)([eE][-+]?\d+)?$/.test(text)) return Number.parseFloat(text);
	return text;
}

/** Split `key: rest` at the first colon that is not inside quotes. */
function splitKey(text: string): { key: string; rest: string } | null {
	let inSingle = false;
	let inDouble = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === "'" && !inDouble) inSingle = !inSingle;
		else if (c === '"' && !inSingle) inDouble = !inDouble;
		else if (c === ":" && !inSingle && !inDouble) {
			const after = text[i + 1];
			if (after === undefined || after === " ") {
				return { key: text.slice(0, i).trim(), rest: text.slice(i + 1).trim() };
			}
		}
	}
	return null;
}

interface Cursor {
	i: number;
}

function parseBlock(lines: Line[], cur: Cursor, indent: number): YamlValue {
	if (cur.i >= lines.length) return null;
	return lines[cur.i].text.startsWith("- ") || lines[cur.i].text === "-"
		? parseSeq(lines, cur, indent)
		: parseMap(lines, cur, indent);
}

function parseSeq(lines: Line[], cur: Cursor, indent: number): YamlValue[] {
	const items: YamlValue[] = [];
	while (cur.i < lines.length) {
		const line = lines[cur.i];
		if (line.indent < indent) break;
		if (line.indent > indent) {
			throw new Error(`yaml: unexpected indentation in sequence (line ${line.lineNo})`);
		}
		if (!line.text.startsWith("-")) break;

		const rest = line.text === "-" ? "" : line.text.slice(2).trim();
		cur.i++;

		if (rest === "") {
			// Nested block belonging to this item.
			items.push(cur.i < lines.length && lines[cur.i].indent > indent ? parseBlock(lines, cur, lines[cur.i].indent) : null);
			continue;
		}

		const kv = splitKey(rest);
		if (kv === null) {
			items.push(parseScalar(rest, line.lineNo));
			continue;
		}

		// `- key: value` starts a mapping whose keys align two columns in.
		const itemIndent = indent + 2;
		const obj: { [k: string]: YamlValue } = {};
		obj[kv.key] = kv.rest === "" ? readNested(lines, cur, itemIndent) : parseScalar(kv.rest, line.lineNo);
		while (cur.i < lines.length && lines[cur.i].indent === itemIndent && !lines[cur.i].text.startsWith("- ")) {
			const sub = lines[cur.i];
			const subKv = splitKey(sub.text);
			if (subKv === null) {
				throw new Error(`yaml: expected "key: value" in mapping (line ${sub.lineNo})`);
			}
			cur.i++;
			obj[subKv.key] = subKv.rest === "" ? readNested(lines, cur, itemIndent) : parseScalar(subKv.rest, sub.lineNo);
		}
		items.push(obj);
	}
	return items;
}

/** Read the block that belongs to a key with no inline value. */
function readNested(lines: Line[], cur: Cursor, parentIndent: number): YamlValue {
	if (cur.i >= lines.length) return null;
	const next = lines[cur.i];
	// A sequence may sit at the parent's own indentation, which is legal YAML.
	if (next.indent === parentIndent && (next.text.startsWith("- ") || next.text === "-")) {
		return parseSeq(lines, cur, parentIndent);
	}
	if (next.indent > parentIndent) return parseBlock(lines, cur, next.indent);
	return null;
}

function parseMap(lines: Line[], cur: Cursor, indent: number): { [k: string]: YamlValue } {
	const obj: { [k: string]: YamlValue } = {};
	while (cur.i < lines.length) {
		const line = lines[cur.i];
		if (line.indent < indent) break;
		if (line.indent > indent) {
			throw new Error(`yaml: unexpected indentation in mapping (line ${line.lineNo})`);
		}
		if (line.text.startsWith("- ")) break;

		const kv = splitKey(line.text);
		if (kv === null) {
			throw new Error(`yaml: expected "key: value" (line ${line.lineNo}): ${line.text}`);
		}
		if (Object.prototype.hasOwnProperty.call(obj, kv.key)) {
			throw new Error(`yaml: duplicate key "${kv.key}" (line ${line.lineNo})`);
		}
		cur.i++;
		obj[kv.key] = kv.rest === "" ? readNested(lines, cur, indent) : parseScalar(kv.rest, line.lineNo);
	}
	return obj;
}

export function parseYaml(src: string): YamlValue {
	const lines = scan(src);
	if (lines.length === 0) return null;
	const cur: Cursor = { i: 0 };
	const value = parseBlock(lines, cur, lines[0].indent);
	if (cur.i < lines.length) {
		throw new Error(`yaml: could not parse past line ${lines[cur.i].lineNo}: ${lines[cur.i].text}`);
	}
	return value;
}
