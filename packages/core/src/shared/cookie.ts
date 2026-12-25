// thnank you node unblocker guy
import {
	Array_sort,
	JSON_parse,
	JSON_stringify,
	Number_isFinite,
	Object_keys,
	String,
	String_charCodeAt,
	String_endsWith,
	String_slice,
	String_startsWith,
	String_toLowerCase,
	_Date,
	_Map,
} from "@/shared/snapshot";
import parse, { splitCookiesString } from "./set-cookie-parser";

/** RFC 6265 5.1.3 domain-match: equal, or a dot-bounded suffix. */
function domainMatches(host: string, domain: string): boolean {
	if (host === domain) return true;
	return host.length > domain.length && String_endsWith(host, "." + domain);
}

/**
 * IPv4 dotted-quad or bracketed IPv6, as `URL.hostname` gives them. An IP host
 * only ever matches a Domain attribute exactly.
 */
function isIpAddress(host: string): boolean {
	if (String_startsWith(host, "[")) return true;
	if (!host) return false;
	for (let i = 0; i < host.length; i++) {
		const c = String_charCodeAt(host, i);
		if (c !== 0x2e && (c < 0x30 || c > 0x39)) return false;
	}
	return true;
}

export type Cookie = {
	name: string;
	value: string;
	path?: string;
	expires?: number;
	maxAge?: number;
	domain?: string;
	hostOnly?: boolean;
	secure?: boolean;
	httpOnly?: boolean;
	sameSite?: string; // "strict"|"lax"|"none" or titlecase variants from parsers
	partitioned?: boolean;
	/** When the cookie was first stored, for RFC 6265 5.4 ordering. */
	creation?: number;
};

export class CookieJar {
	private cookies: Record<string, Cookie> = {};
	// Index by domain (without leading dot)
	private byDomain: _Map<string, Cookie[]> = new _Map();

	private defaultPath(url: URL): string {
		const pathname = url.pathname;
		if (!pathname || !pathname.startsWith("/")) return "/";
		const lastSlash = pathname.lastIndexOf("/");
		if (lastSlash <= 0) return "/";
		return pathname.slice(0, lastSlash);
	}

	private pathMatches(requestPath: string, cookiePath: string): boolean {
		if (requestPath === cookiePath) return true;
		if (!requestPath.startsWith(cookiePath)) return false;
		if (cookiePath.endsWith("/")) return true;
		return requestPath.charAt(cookiePath.length) === "/";
	}

	private indexCookie(c: Cookie) {
		const key = c.domain!.slice(1);
		let bucket = this.byDomain.get(key);
		if (!bucket) {
			bucket = [];
			this.byDomain.set(key, bucket);
		}
		bucket.push(c);
	}

	private unindexCookie(c: Cookie) {
		const key = c.domain!.slice(1);
		const bucket = this.byDomain.get(key);
		if (!bucket) return;
		const i = bucket.indexOf(c);
		if (i >= 0) bucket.splice(i, 1);
		if (bucket.length === 0) this.byDomain.delete(key);
	}

	private removeById(id: string) {
		const prev = this.cookies[id];
		if (prev) this.unindexCookie(prev);
		delete this.cookies[id];
	}

	setCookies(cookieString: string, url: URL) {
		// one header can carry several cookies (some servers combine them);
		// the splitter keeps the commas inside an Expires date together
		const headerStrings = splitCookiesString(cookieString);

		for (let headerIndex = 0; headerIndex < headerStrings.length; headerIndex++) {
			const parsedCookies = parse(headerStrings[headerIndex]);

			for (const parsedCookie of parsedCookies) {
				const lowerName = String_toLowerCase(parsedCookie.name);

				if (String_startsWith(lowerName, "__secure-")) {
					if (!parsedCookie.secure) continue;
				} else if (String_startsWith(lowerName, "__host-")) {
					if (!parsedCookie.secure) continue;
					if (parsedCookie.domain) continue;
					if (parsedCookie.path !== "/") continue;
				}

				// RFC 6265 5.3: a Domain attribute is normalized (leading dot
				// ignored, case-insensitive) and has to domain-match the
				// request host, or the cookie is ignored entirely. Without
				// this, any site could plant cookies for any other site.
				if (parsedCookie.domain !== undefined) {
					let domain = String_toLowerCase(String(parsedCookie.domain));
					if (String_startsWith(domain, ".")) {
						domain = String_slice(domain, 1);
					}
					// a trailing dot, an empty domain, or one that does not
					// match the host
					if (
						!domain ||
						String_endsWith(domain, ".") ||
						!domainMatches(url.hostname, domain)
					) {
						continue;
					}
					// an IP host is never a suffix-match: 0.0.1 must not match
					// 127.0.0.1
					if (
						isIpAddress(url.hostname) &&
						domain !== String_toLowerCase(url.hostname)
					) {
						continue;
					}
					parsedCookie.domain = domain;
				}

				const hostOnly = !parsedCookie.domain;
				const expiresTime = parsedCookie.expires?.getTime();
				const expires = Number_isFinite(expiresTime) ? expiresTime : undefined;
				const cookie: Cookie = {
					...parsedCookie,
					hostOnly,
					expires,
				};

				if (!cookie.domain) cookie.domain = url.hostname;
				if (!String_startsWith(cookie.domain, ".")) {
					cookie.domain = "." + cookie.domain;
				}
				if (!cookie.path || !String_startsWith(cookie.path, "/")) {
					cookie.path = this.defaultPath(url);
				}
				if (!cookie.sameSite) cookie.sameSite = "lax";

				const id = `${cookie.domain}@${cookie.path}@${cookie.name}`;

				if (typeof cookie.maxAge === "number") {
					if (!Number_isFinite(cookie.maxAge)) {
						delete cookie.maxAge;
					} else if (cookie.maxAge <= 0) {
						this.removeById(id);
						continue;
					} else {
						cookie.expires = _Date.now() + cookie.maxAge * 1000;
					}
				}

				const prev = this.cookies[id];
				if (prev) this.unindexCookie(prev);
				// RFC 6265 5.3 step 11.3: an updated cookie keeps its creation time
				cookie.creation = prev?.creation ?? _Date.now();
				this.cookies[id] = cookie;
				this.indexCookie(cookie);
			}
		}
	}

	// SameSite enforcement context passed to getCookieList / getCookies.
	// "strict"     – same-site request; all cookies allowed
	// "lax"        – cross-site top-level GET/HEAD navigation; Strict blocked, Lax+None allowed
	// "cross-site" – cross-site subresource or non-GET navigation; only None allowed
	//
	// The cookies matching `url`, as the stored records. `getCookies` serializes
	// these for a Cookie header or `document.cookie`; the Cookie Store API needs
	// the attributes too, so the matching lives here and the two share it.
	getCookieList(
		url: URL,
		fromJs: boolean,
		sameSiteContext: "strict" | "lax" | "cross-site" = "strict"
	): Cookie[] {
		const now = _Date.now();
		const hostname = url.hostname;
		const pathname = url.pathname;
		const validCookies: Cookie[] = [];

		// Walk the hostname's domain suffix chain
		let key: string | undefined = hostname;
		while (key !== undefined) {
			const bucket = this.byDomain.get(key);
			if (bucket) {
				for (const cookie of bucket) {
					if (cookie.expires !== undefined && cookie.expires < now) continue;

					if (cookie.hostOnly && key !== hostname) continue;

					// Scramjet proxies all origins as HTTPS (including those served over HTTP),
					// so we don't enforce the Secure attribute based on protocol here.
					// if (cookie.secure && url.protocol !== "https:") continue;
					if (cookie.httpOnly && fromJs) continue;
					if (!this.pathMatches(pathname, cookie.path!)) continue;

					// SameSite enforcement — compare case-insensitively since parsers may
					// return "Strict"/"Lax"/"None" (titlecase) or "strict"/"lax"/"none".
					const cs = (cookie.sameSite ?? "lax").toLowerCase();
					if (sameSiteContext === "cross-site") {
						// Only SameSite=None cookies are sent cross-site
						if (cs !== "none") continue;
					} else if (sameSiteContext === "lax") {
						// Lax top-level navigation: block Strict, allow Lax and None
						if (cs === "strict") continue;
					}
					// "strict" context: all cookies allowed (no filtering)

					validCookies.push(cookie);
				}
			}
			const dot = key.indexOf(".");
			key = dot === -1 ? undefined : key.slice(dot + 1);
		}

		// RFC 6265 5.4: longer paths first, then the earlier creation time,
		// so a server that reads the first same-named cookie sees what
		// Chrome would give it
		Array_sort(validCookies, (a, b) => {
			const aLength = a.path!.length;
			const bLength = b.path!.length;
			if (aLength !== bLength) return bLength - aLength;
			return (a.creation ?? 0) - (b.creation ?? 0);
		});

		return validCookies;
	}

	getCookies(
		url: URL,
		fromJs: boolean,
		sameSiteContext: "strict" | "lax" | "cross-site" = "strict"
	): string {
		return this.getCookieList(url, fromJs, sameSiteContext)
			.map((cookie) =>
				cookie.name ? `${cookie.name}=${cookie.value}` : cookie.value
			)
			.join("; ");
	}

	load(cookies: string | Record<string, Cookie>) {
		if (typeof cookies === "object") {
			dbg.error("CookieJar.load was handed an object, not a serialized jar");
			return;
		}
		const parsed: Record<string, Cookie> = JSON_parse(cookies);
		this.cookies = {};
		this.byDomain.clear();
		const ids = Object_keys(parsed);
		for (let i = 0; i < ids.length; i++) {
			const id = ids[i];
			const c = parsed[id];
			// a persisted entry can be from an older format or edited by hand:
			// skip what indexing could not represent instead of crashing
			if (!c || typeof c.domain !== "string" || !c.domain) continue;
			if (!String_startsWith(c.domain, ".")) c.domain = "." + c.domain;
			if (!c.path) c.path = "/";
			if (typeof c.expires === "string") {
				const t = _Date.parse(c.expires as unknown as string);
				c.expires = Number_isFinite(t) ? t : undefined;
			}
			this.cookies[id] = c;
			this.indexCookie(c);
		}
	}

	clear() {
		this.cookies = {};
		this.byDomain.clear();
	}

	dump(): string {
		return JSON_stringify(this.cookies);
	}
}
