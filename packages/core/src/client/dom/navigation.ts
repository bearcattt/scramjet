/**
 * The Navigation API.
 *
 * https://html.spec.whatwg.org/multipage/nav-history-apis.html#navigation-api
 *
 * Every engine ships it now (Chrome 102, Firefox 147, Safari 26.2), so instead
 * of deleting it the proxy keeps it and rewrites the URLs it hands out and
 * takes in. Its entries are the browser's session history entries for this
 * frame, which the proxy keeps in lockstep with the site's history (see
 * `dom/history.ts`), so entry identity, keys and traversal need no emulation.
 */

import { ScramjetClient } from "@client/index";
import { Arguments, Returns, Type } from "@client/webidl";

export const enabled = (_client: ScramjetClient, self: Self) =>
	"Navigation" in self;

export default function (client: ScramjetClient, _self: Self) {
	client.Intercept(
		class extends Navigation {
			@Arguments("USVString", "optional NavigationNavigateOptions options = {}")
			@Returns("NavigationResult")
			// eslint-disable-next-line scramjet-core/intercept-brand-check -- calls super.navigate on every path; Navigation is missing from lib.dom
			navigate(
				url: string,
				options?: NavigationNavigateOptions,
			): NavigationResult {
				// the argument resolves against the site's URL, not the proxy's
				return super.navigate(
					client.rewriteUrl(url, { navigateType: "location" }),
					options,
				);
			}
		},
	);

	client.Intercept(
		class extends NavigationHistoryEntry {
			@Type("USVString?")
			get url(): string | null {
				const url = super.url;

				return url === null ? null : client.unrewriteUrl(url);
			}
		},
	);

	client.Intercept(
		class extends NavigationDestination {
			@Type("USVString")
			// eslint-disable-next-line scramjet-core/intercept-brand-check -- reads super.url on every path; NavigationDestination is missing from lib.dom
			get url(): string {
				const url = super.url;

				return client.unrewriteUrl(url);
			}
		},
	);
}
