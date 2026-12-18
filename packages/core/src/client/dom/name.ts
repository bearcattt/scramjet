/**
 * `window.name` in the emulated top-level.
 *
 * https://html.spec.whatwg.org/multipage/nav-history-apis.html#dom-name
 *
 * Its real name is what targets below it say to reach it (see
 * `client.frameName`). Once the page sets a name, that is the real one, so a
 * popup's `target="main"` finds its opener the way it does natively. Until
 * then it is one scramjet made up, which reads as the empty string a top-level
 * starts out with.
 */

import { GlobalScope, ScramjetClient } from "@client/index";
import { Type } from "@client/webidl";
import { isGeneratedFrameName } from "@client/helpers";
import { String_startsWith } from "@/shared/snapshot";

// before any script of the page's can read the name
export const order = -10;

export default function (client: ScramjetClient, _self: Self) {
	if (!client.isEmulatedTop) return;

	client.Intercept(
		class extends GlobalScope {
			@Type("DOMString")
			static get name(): string {
				const stored = client.box.pageNames.get(this as object);
				if (stored !== undefined) return stored;

				const name: string = new client.native.window(this).name;

				return isGeneratedFrameName(name) ? "" : name;
			}

			@Type("DOMString")
			static set name(value: string) {
				const name = String(value);
				// a leading "_" makes it a keyword: the browser resolves `_top`
				// before it ever looks at a browsing context's name, so a frame
				// named like one could never be targeted by it - and writing it
				// natively would capture the keyword for the real top instead of
				// the emulated one. The page reads its own name back, the router
				// keeps the generated one.
				if (String_startsWith(name, "_")) {
					client.box.pageNames.set(this as object, name);

					return;
				}

				client.box.pageNames.delete(this as object);
				new client.native.window(this).name = name;
			}
		},
	);
}
