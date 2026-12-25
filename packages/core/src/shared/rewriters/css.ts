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
	String_substring,
} from "@/shared/snapshot";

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
const mayHoldUrl = /url\(|@import/i;

export function cssMayHoldUrl(css: string): boolean {
	return RegExp_exec(mayHoldUrl, css) !== null;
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
	css = css.replace(
		urlRegex,
		(
			match,
			doubleQuotedUrl: string | undefined,
			singleQuotedUrl: string | undefined,
			unquotedUrl: string | undefined
		) => {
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
	css = css.replace(Atruleregex, (match, importStatement: string) => {
		const rewritten = importStatement.replace(
			/^(url\(['"]?|['"]|)(.+?)(['"]|['"]?\)|)$/gm,
			(match: string, firstQuote: string, url: string, endQuote: string) => {
				if (firstQuote.startsWith("url")) {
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
	});

	return css;
}
