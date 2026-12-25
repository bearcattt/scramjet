import {
	URLMeta,
	isFragmentOnly,
	rewriteUrl,
	unrewriteUrl,
} from "@rewriters/url";
import { ScramjetContext } from "@/shared";
import {
	RegExp_exec,
	String,
	String_charCodeAt,
	String_fromCharCode,
	String_fromCodePoint,
	String_indexOf,
	String_startsWith,
	String_substring,
	String_toLowerCase,
} from "@/shared/snapshot";

type SourceRange = [number, number];

/**
 * Ranges of CSS comments and quoted strings, so that `url(...)` or
 * `image-set(...)` inside either is not treated as a token to rewrite.
 */
function nonCodeRanges(css: string): SourceRange[] {
	const ranges: SourceRange[] = [];
	let i = 0;
	while (i < css.length) {
		const c = String_charCodeAt(css, i);
		if (c === 0x22 || c === 0x27) {
			const start = i;
			i++;
			while (i < css.length) {
				const sc = String_charCodeAt(css, i);
				if (sc === 0x5c) {
					i += 2;
					continue;
				}
				i++;
				if (sc === c) break;
			}
			ranges[ranges.length] = [start, i];
		} else if (c === 0x2f && String_charCodeAt(css, i + 1) === 0x2a) {
			const start = i;
			const end = String_indexOf(css, "*/", i + 2);
			i = end === -1 ? css.length : end + 2;
			ranges[ranges.length] = [start, i];
		} else {
			i++;
		}
	}

	return ranges;
}

function inRanges(ranges: SourceRange[], offset: number): boolean {
	for (let i = 0; i < ranges.length; i++) {
		if (offset >= ranges[i][0] && offset < ranges[i][1]) return true;
	}

	return false;
}

function isHexDigit(code: number): boolean {
	return (
		(code >= 0x30 && code <= 0x39) ||
		(code >= 0x41 && code <= 0x46) ||
		(code >= 0x61 && code <= 0x66)
	);
}

function hexValue(code: number): number {
	if (code >= 0x30 && code <= 0x39) return code - 0x30;
	if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
	return code - 0x61 + 10;
}

function isCssWhitespace(code: number): boolean {
	return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d;
}

/**
 * CSS-unescape a token's value (css-syntax-3 §4.3.7): `\66 oo` -> `foo`,
 * `\ ` -> a space. The URL is resolved against a base only after this, since
 * a backslash left in it is a path separator to the URL parser.
 */
function decodeCssEscapes(input: string): string {
	let out = "";
	for (let i = 0; i < input.length; i++) {
		const c = input[i];
		if (c !== "\\") {
			out += c;
			continue;
		}
		i++;
		if (i >= input.length) {
			out += "\uFFFD";
			break;
		}
		const code = String_charCodeAt(input, i);
		if (isHexDigit(code)) {
			let value = 0;
			let digits = 0;
			while (
				i < input.length &&
				digits < 6 &&
				isHexDigit(String_charCodeAt(input, i))
			) {
				value = value * 16 + hexValue(String_charCodeAt(input, i));
				i++;
				digits++;
			}
			// one CSS whitespace after the hex digits is part of the escape
			if (i < input.length && isCssWhitespace(String_charCodeAt(input, i))) {
				i++;
			}
			i--;
			out +=
				value === 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)
					? "\uFFFD"
					: String_fromCodePoint(value);
		} else if (code === 0x0a || code === 0x0c) {
			// an escaped newline is a line continuation, producing nothing
		} else if (code === 0x0d) {
			// CRLF is one newline
			if (
				i + 1 < input.length &&
				String_charCodeAt(input, i + 1) === 0x0a
			) {
				i++;
			}
		} else {
			out += String_fromCharCode(code);
		}
	}
	return out;
}

/** Escape a value for a CSS string in `quote`, preserving its style. */
function encodeCssString(input: string, quote: string): string {
	let out = "";
	for (let i = 0; i < input.length; i++) {
		const c = input[i];
		if (c === "\\" || c === quote) {
			out += "\\" + c;
		} else if (c === "\n") {
			out += "\\a ";
		} else if (c === "\r") {
			out += "\\d ";
		} else if (c === "\f") {
			out += "\\c ";
		} else {
			out += c;
		}
	}
	return out;
}

export function rewriteCss(
	css: string,
	context: ScramjetContext,
	meta: URLMeta
) {
	return handleCss("rewrite", css, context, meta);
}

export function unrewriteCss(css: string, context: ScramjetContext) {
	return handleCss("unrewrite", css, context);
}

/**
 * Whether `css` has anything {@link handleCss} would change: a `url(` or an
 * `@import`, as its two expressions spell them. Most of what goes through here
 * - an animation's `transform`, a `--var` - has neither, and both expressions
 * cost far more than this to run over it.
 */
const mayHoldUrl = /url\(|@import|image-set\(/i;

export function cssMayHoldUrl(css: string): boolean {
	return RegExp_exec(mayHoldUrl, css) !== null;
}

/** Index after the closing quote of the string starting at `start`. */
function stringEnd(css: string, start: number): number {
	const quote = String_charCodeAt(css, start);
	let i = start + 1;
	while (i < css.length) {
		const c = String_charCodeAt(css, i);
		if (c === 0x5c) {
			i += 2;
			continue;
		}
		i++;
		if (c === quote) return i;
	}
	return css.length;
}

/**
 * Rewrite the quoted URL at the start of an image-set() option. Other strings
 * in the function - `type("image/png")` - are not URLs and are left alone.
 */
function rewriteImageSetOptions(
	input: string,
	rewrite: (url: string) => string
): string {
	let out = "";
	let i = 0;
	while (i <= input.length) {
		const start = i;
		let depth = 0;
		let quote = 0;
		while (i < input.length) {
			const c = String_charCodeAt(input, i);
			if (quote !== 0) {
				if (c === 0x5c) {
					i += 2;
					continue;
				}
				if (c === quote) quote = 0;
				i++;
				continue;
			}
			if (c === 0x22 || c === 0x27) {
				quote = c;
				i++;
				continue;
			}
			if (c === 0x2f && String_charCodeAt(input, i + 1) === 0x2a) {
				const end = String_indexOf(input, "*/", i + 2);
				i = end === -1 ? input.length : end + 2;
				continue;
			}
			if (c === 0x28) {
				depth++;
				i++;
				continue;
			}
			if (c === 0x29) {
				depth--;
				i++;
				continue;
			}
			if (c === 0x2c && depth === 0) break;
			i++;
		}

		const end = i;
		let option = String_substring(input, start, end);
		let p = 0;
		while (p < option.length) {
			const c = String_charCodeAt(option, p);
			if (isCssWhitespace(c)) {
				p++;
				continue;
			}
			if (c === 0x2f && String_charCodeAt(option, p + 1) === 0x2a) {
				const commentEnd = String_indexOf(option, "*/", p + 2);
				p = commentEnd === -1 ? option.length : commentEnd + 2;
				continue;
			}
			break;
		}
		const first = String_charCodeAt(option, p);
		if (first === 0x22 || first === 0x27) {
			const quote = option[p];
			const rawEnd = stringEnd(option, p);
			const closed =
				rawEnd > p + 1 && String_charCodeAt(option, rawEnd - 1) === String_charCodeAt(option, p);
			if (closed) {
				const raw = String_substring(option, p + 1, rawEnd - 1);
				const url = decodeCssEscapes(raw);
				if (url.length > 0 && !isFragmentOnly(url)) {
					const rewritten = rewrite(String_trimCss(url));
					option =
						String_substring(option, 0, p + 1) +
						encodeCssString(rewritten, quote) +
						String_substring(option, rawEnd - 1);
				}
			}
		}
		out += option;
		if (i < input.length) {
			out += ",";
			i++;
		} else {
			break;
		}
	}

	return out;
}

function String_trimCss(value: string): string {
	let start = 0;
	let end = value.length;
	while (start < end && isCssWhitespace(String_charCodeAt(value, start))) start++;
	while (end > start && isCssWhitespace(String_charCodeAt(value, end - 1))) end--;
	return String_substring(value, start, end);
}

/**
 * Rewrite string URLs inside image-set() / -webkit-image-set() outside comments
 * and strings.
 */
function rewriteImageSetUrls(
	css: string,
	type: "rewrite" | "unrewrite",
	context: ScramjetContext,
	meta?: URLMeta
): string {
	const pattern = /(?:-webkit-)?image-set\(/gi;
	const ranges = nonCodeRanges(css);
	const rewrite = (url: string) =>
		type === "rewrite"
			? rewriteUrl(url, context, meta!)
			: unrewriteUrl(url, context);

	let out = "";
	let last = 0;
	let match: RegExpExecArray | null;
	while ((match = RegExp_exec(pattern, css)) !== null) {
		const start = match.index!;
		if (inRanges(ranges, start)) {
			pattern.lastIndex = start + 1;
			continue;
		}
		const open = start + match[0].length;
		let i = open;
		let depth = 1;
		while (i < css.length && depth > 0) {
			const c = String_charCodeAt(css, i);
			if (c === 0x22 || c === 0x27) {
				i = stringEnd(css, i);
				continue;
			}
			if (c === 0x2f && String_charCodeAt(css, i + 1) === 0x2a) {
				const end = String_indexOf(css, "*/", i + 2);
				i = end === -1 ? css.length : end + 2;
				continue;
			}
			if (c === 0x28) depth++;
			else if (c === 0x29) depth--;
			i++;
		}
		if (depth !== 0) break;
		const close = i - 1;
		const inner = String_substring(css, open, close);
		out +=
			String_substring(css, last, open) +
			rewriteImageSetOptions(inner, rewrite);
		last = close;
		pattern.lastIndex = i;
	}

	if (last === 0) return css;
	return out + String_substring(css, last);
}

function handleCss(
	type: "rewrite" | "unrewrite",
	css: string,
	context: ScramjetContext,
	meta?: URLMeta
) {
	// regex from vk6 (https://github.com/ading2210)
	const urlRegex =
		/url\((?:\s*"((?:\\.|[^"])+)"\s*|\s*'((?:\\.|[^'])+)'\s*|((?!\s*['"])(?!\s*\))(?:\\.|[^)])+?))\)/gmi;
	const Atruleregex =
		/@import\s+(url\s*?\(.{0,9999}?\)|['"].{0,9999}?['"]|.{0,9999}?)($|\s|;)/gmi;
	css = String(css);
	if (!cssMayHoldUrl(css)) return css;
	const commentRanges = nonCodeRanges(css);
	css = css.replace(
		urlRegex,
		(
			match,
			doubleQuotedUrl: string | undefined,
			singleQuotedUrl: string | undefined,
			unquotedUrl: string | undefined,
			offset: number
		) => {
			if (inRanges(commentRanges, offset)) return match;
			const raw = doubleQuotedUrl ?? singleQuotedUrl ?? unquotedUrl;
			const url = decodeCssEscapes(raw);

			// https://drafts.csswg.org/css-values-4/#local-urls - a URL whose
			// first character is `#` is a reference to an element in the
			// document that uses the style (an SVG gradient, clip path, mask,
			// filter or marker). It is never resolved against a base, so a
			// rewritten one is an external resource that never renders
			if (isFragmentOnly(url)) return match;

			const encodedUrl =
				type === "rewrite"
					? rewriteUrl(url.trim(), context, meta!)
					: unrewriteUrl(url.trim(), context);

			// the token's own text is left alone: splice the new URL in where
			// the old one was, searched from after `url(`, so the source's
			// quoting and whitespace survive and a short URL cannot match
			// inside the function name
			if (raw === url) {
				const at = String_indexOf(match, raw, 4);
				if (at !== -1) {
					return (
						String_substring(match, 0, at) +
						encodedUrl +
						String_substring(match, at + raw.length)
					);
				}
			}

			// escapes were involved, so the original spelling cannot be
			// reused: serialize canonically, escaped for the quote
			const quote = singleQuotedUrl !== undefined ? "'" : '"';
			return `url(${quote}${encodeCssString(encodedUrl, quote)}${quote})`;
		}
	);
	const importRanges = nonCodeRanges(css);
	css = css.replace(
		Atruleregex,
		(
			match,
			importStatement: string,
			_terminator: string,
			offset: number
		) => {
			if (inRanges(importRanges, offset)) return match;
			const rewritten = importStatement.replace(
				/^(url\(['"]?|['"]|)(.+?)(['"]|['"]?\)|)$/gim,
				(match: string, firstQuote: string, url: string, endQuote: string) => {
					if (String_startsWith(String_toLowerCase(firstQuote), "url")) {
						return match;
					}
					const decoded = decodeCssEscapes(url);
					const encodedUrl =
						type === "rewrite"
							? rewriteUrl(decoded.trim(), context, meta!)
							: unrewriteUrl(decoded.trim(), context);

					// unchanged when the source had no escapes, as before; escapes
					// force escaping the result for the quote it goes back into
					const value =
						decoded === url
							? encodedUrl
							: encodeCssString(
									encodedUrl,
									firstQuote === "'" ? "'" : '"'
								);

					return `${firstQuote}${value}${endQuote}`;
				}
			);

			// a callback, not the string: a fragment is not percent-encoded, and
			// `$` in it would be read as a replacement pattern
			return match.replace(importStatement, () => rewritten);
		}
	);

	return rewriteImageSetUrls(css, type, context, meta);
}
