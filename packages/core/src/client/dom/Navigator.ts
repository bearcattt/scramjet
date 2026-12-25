import { ScramjetClient } from "@client/index";
import { Arguments, Returns } from "@client/webidl";
import {
	RegExp_exec,
	String_indexOf,
	String_startsWith,
	String_toLowerCase,
	_URL,
	_Set,
} from "@/shared/snapshot";

// https://html.spec.whatwg.org/multipage/system-state.html#protocol-handler-parameters
const SAFE_SCHEMES = new _Set([
	"bitcoin",
	"dat",
	"dweb",
	"geo",
	"im",
	"ipfs",
	"ipns",
	"magnet",
	"mailto",
	"matrix",
	"mms",
	"news",
	"nntp",
	"openpgp4fpr",
	"sip",
	"sms",
	"smsto",
	"ssb",
	"tel",
	"urn",
	"webcal",
	"wtai",
	"xmpp",
]);
const SCHEME_SYNTAX = /^[a-zA-Z][a-zA-Z0-9+.-]*$/;

export default function (client: ScramjetClient) {
	const validateHandler = (
		method: "registerProtocolHandler" | "unregisterProtocolHandler",
		scheme: string,
		url: string
	) => {
		if (RegExp_exec(SCHEME_SYNTAX, scheme) === null) {
			throw client.errors.domException("SecurityError", {
				execute: method,
				on: "Navigator",
				detail: `The scheme name '${scheme}' is not allowed by URI syntax (RFC3986).`,
			});
		}

		const lowerScheme = String_toLowerCase(scheme);
		if (
			!String_startsWith(lowerScheme, "web+") &&
			!SAFE_SCHEMES.has(lowerScheme)
		) {
			throw client.errors.domException("SecurityError", {
				execute: method,
				on: "Navigator",
				detail: `The scheme '${scheme}' doesn't belong to the scheme allowlist. Please prefix non-allowlisted schemes with the string 'web+'.`,
			});
		}

		let parsed: _URL;
		try {
			parsed = new _URL(url, client.url.href);
		} catch {
			throw client.errors.domException("SyntaxError", {
				execute: method,
				on: "Navigator",
				detail: `The url provided ('${url}') is not a valid URL.`,
			});
		}

		if (parsed.origin !== client.url.origin) {
			throw client.errors.domException("SecurityError", {
				execute: method,
				on: "Navigator",
				detail: "Can only register custom handler in the document's origin.",
			});
		}

		if (String_indexOf(parsed.href, "%s") === -1) {
			throw client.errors.domException("SyntaxError", {
				execute: method,
				on: "Navigator",
				detail: `The url provided ('${parsed.href}') does not contain '%s'.`,
			});
		}
	};

	client.Intercept(class extends Navigator {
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
			validateHandler("registerProtocolHandler", scheme, url);
		}

		@Arguments("DOMString", "USVString")
		@Returns("undefined")
		unregisterProtocolHandler(scheme: string, url: string): void {
			void super.userAgent;
			validateHandler("unregisterProtocolHandler", scheme, url);
		}
	});
}
