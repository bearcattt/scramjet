import { ScramjetClient } from "@client/index";
import { Arguments, Returns } from "@client/webidl";
import {
	_URL,
	Array_includes,
	String_indexOf,
	String_startsWith,
	String_charCodeAt,
	String_toLowerCase,
} from "@/shared/snapshot";

/**
 * The schemes a handler may be registered for without a `web+` prefix.
 *
 * https://html.spec.whatwg.org/multipage/system-state.html#protocol-handler-safelisted-schemes
 */
const SAFELISTED_SCHEMES = [
	"bitcoin",
	"ftp",
	"ftps",
	"mailto",
	"magnet",
	"news",
	"nntp",
	"openpgp4fpr",
	"sftp",
	"sip",
	"sms",
	"smsto",
	"ssh",
	"tel",
	"url",
	"webcal",
	"wtai",
	"xmpp",
];

/**
 * The validation both methods do before touching the handler table.
 *
 * https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-registerprotocolhandler
 *
 * Registration itself is left alone - the proxy cannot promise the user agent
 * side of it - but a call that the browser would reject must reject here too,
 * with the browser's own error, or a site's error handling sees success where
 * the spec says throw.
 */
function validateProtocolHandler(
	client: ScramjetClient,
	method: string,
	scheme: string,
	url: string,
) {
	const lower = String_toLowerCase(scheme);
	const reject = (name: string, detail: string): never => {
		throw client.errors.domException(name, {
			execute: method,
			on: "Navigator",
			detail,
		});
	};

	// https://url.spec.whatwg.org/#scheme-start-state - ALPHA followed by
	// ALPHA / DIGIT / "+" / "-" / ".". Parsed by hand rather than with the URL
	// parser, which rejects a bare "http:" even though the scheme is fine.
	let schemeOk = lower.length > 0;
	for (let i = 0; i < lower.length; i++) {
		const c = String_charCodeAt(lower, i);
		const alpha = (c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a);
		const digit = c >= 0x30 && c <= 0x39;
		if (
			i === 0
				? !alpha
				: !(alpha || digit || c === 0x2b || c === 0x2d || c === 0x2e)
		) {
			schemeOk = false;
			break;
		}
	}
	if (!schemeOk) {
		reject(
			"SecurityError",
			`The scheme name '${scheme}' is not allowed by URI syntax (RFC3986).`,
		);
	}
	if (
		!Array_includes(SAFELISTED_SCHEMES, lower) &&
		!String_startsWith(lower, "web+")
	) {
		reject(
			"SecurityError",
			`The scheme '${scheme}' doesn't belong to the scheme allowlist. Please prefix non-allowlisted schemes with the string 'web+'.`,
		);
	}

	let parsed: URL;
	try {
		parsed = new _URL(url, client.meta.base);
	} catch {
		return reject("SyntaxError", `The url provided ('${url}') is invalid.`);
	}
	if (
		(parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
		parsed.origin !== client.url.origin
	) {
		reject(
			"SecurityError",
			"Can only register custom handler in the document's origin.",
		);
	}

	if (
		method === "registerProtocolHandler" &&
		String_indexOf(url, "%s") === -1
	) {
		reject("SyntaxError", `The url provided ('${url}') does not contain '%s'.`);
	}
}

export default function (client: ScramjetClient) {
	client.Intercept(
		class extends Navigator {
			@Arguments("USVString", "optional BodyInit?")
			@Returns("boolean")
			sendBeacon(url: string, data?: BodyInit | null): boolean {
				return super.sendBeacon(client.rewriteUrl(url), data);
			}

			// protocol handlers will not work out of the box since there's no guarantee the service worker will be set up
			// or any other expectations that the user agent might need
			// sites can set this up themselves if they want to
			@Arguments("DOMString", "USVString")
			@Returns("undefined")
			registerProtocolHandler(scheme: string, url: string): void {
				// a body that does nothing still owes a bad receiver the native's
				// "Illegal invocation": `Navigator.prototype
				// .registerProtocolHandler.call({}, "web+x", "/?=%s")` is a
				// TypeError, not a silent no-op. Any attribute read brand-checks
				void super.userAgent;

				validateProtocolHandler(client, "registerProtocolHandler", scheme, url);
			}

			@Arguments("DOMString", "USVString")
			@Returns("undefined")
			unregisterProtocolHandler(scheme: string, url: string): void {
				void super.userAgent;

				validateProtocolHandler(
					client,
					"unregisterProtocolHandler",
					scheme,
					url,
				);
			}
		},
	);
}
