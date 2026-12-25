/**
 * Guard the non-obvious ways of assigning `window.location` / `document.location`
 * (`Reflect.set`, `Object.assign`) so a `javascript:` URL still goes through
 * Scramjet's JavaScript rewriter instead of running against the real globals.
 *
 * https://developer.mozilla.org/en-US/docs/Web/API/Location
 * https://tc39.es/ecma262/#sec-reflect.set
 * https://tc39.es/ecma262/#sec-object.assign
 */

import { iswindow } from "@client/entry";
import { ScramjetClient } from "@client/index";
import {
	Object_getOwnPropertyDescriptor,
	Reflect_get,
	String,
} from "@/shared/snapshot";

export default function (client: ScramjetClient) {
	if (!iswindow) return;

	const isLocationTarget = (target: unknown): boolean =>
		target === client.global || target === client.global.document;

	const usvString = (value: unknown): string => {
		if (typeof value === "symbol") {
			const global = new client.native.window(client.global);
			throw new global.TypeError("Cannot convert a Symbol value to a string");
		}

		return String(value);
	};

	client.Proxy("Reflect.set", {
		apply(ctx) {
			if (
				ctx.args.length >= 3 &&
				ctx.args[1] === "location" &&
				isLocationTarget(ctx.args[0]) &&
				(ctx.args.length < 4 || ctx.args[3] === ctx.args[0])
			) {
				client.locationProxy.href = usvString(ctx.args[2]);

				return true;
			}

			return ctx.call();
		},
	});

	client.Proxy("Object.assign", {
		apply(ctx) {
			if (ctx.args.length < 2 || !isLocationTarget(ctx.args[0])) {
				return ctx.call();
			}

			let changed = false;
			const args: unknown[] = [ctx.args[0]];
			for (let i = 1; i < ctx.args.length; i++) {
				const source = ctx.args[i];
				if (
					source === null ||
					source === undefined ||
					(typeof source !== "object" && typeof source !== "function")
				) {
					args[i] = source;
					continue;
				}

				const descriptor = Object_getOwnPropertyDescriptor(
					source as object,
					"location"
				);
				if (!descriptor || !descriptor.enumerable) {
					args[i] = source;
					continue;
				}

				changed = true;
				// The native Object.assign still walks the source's own keys and
				// invokes getters in order; only the `location` value it reads is
				// rewritten before the native Location setter sees it.
				args[i] = new Proxy(source as object, {
					get(target, prop) {
						const value = Reflect_get(target, prop, target);
						if (prop === "location") {
							return client.rewriteUrl(usvString(value), {
								navigateType: "location",
							});
						}

						return value;
					},
				});
			}

			if (!changed) return ctx.call();

			return ctx.next(ctx.this, args);
		},
	});
}
