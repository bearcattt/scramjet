/**
 * `MutationObserver` record filtering for the attribute mirror.
 *
 * A rewritten attribute is stored as two live attributes - the rewritten one
 * under the page's name and the page's value in `scramjet-attr-<name>` - and
 * a stripped one (`nonce`, `sandbox`, a blanked `integrity`) only as its
 * mirror. The native observer therefore reports the internal bookkeeping and
 * proxy URLs where the page expects one record per visible attribute change
 * with the author's value as `oldValue`.
 *
 * https://dom.spec.whatwg.org/#interface-mutationobserver
 */

import { ScramjetClient } from "@client/index";
import { Constructor, Returns } from "@client/webidl";
import {
	localPart,
	mirrorAttributeName,
	mirroredAttributeName,
} from "@client/attributes";
import {
	Array_isArray,
	Object_create,
	Object_getOwnPropertyDescriptor,
	Reflect_apply,
	Reflect_get,
	_Set,
} from "@/shared/snapshot";

function wrapRecord(
	record: MutationRecord,
	name: string,
	oldValue: string | null
): MutationRecord {
	return new Proxy(record, {
		get(target, prop) {
			if (prop === "attributeName") return name;
			if (prop === "oldValue") return oldValue;

			return Reflect_get(target, prop, target);
		},
	});
}

function filterRecords(records: MutationRecord[]): MutationRecord[] {
	const out: MutationRecord[] = [];
	for (let i = 0; i < records.length; i++) {
		const record = records[i];
		if (record.type !== "attributes") {
			out[out.length] = record;
			continue;
		}

		const name = record.attributeName;
		if (name === null) {
			out[out.length] = record;
			continue;
		}

		const visible = mirroredAttributeName(name);
		const next = records[i + 1];

		if (visible === null) {
			// A URL/style write through CSSOM changes the real attribute first
			// and then updates its mirror. Pair the two so the page gets one
			// record carrying the author-space oldValue.
			if (
				next &&
				next.type === "attributes" &&
				next.target === record.target &&
				next.attributeName !== null &&
				mirroredAttributeName(next.attributeName) === name
			) {
				out[out.length] = wrapRecord(record, name, next.oldValue);
				i++;
				continue;
			}
			out[out.length] = record;
			continue;
		}

		// an internal attribute with no page-visible counterpart
		if (visible === "") continue;

		// A rewritten attribute is written mirror-first and then under its
		// real name. Its oldValue is the proxy URL, so the mirror's
		// author-space oldValue is what the page gets. Namespaced attributes
		// (xlink:href) record only their local name under a namespace.
		const local = localPart(visible);
		if (
			next &&
			next.type === "attributes" &&
			next.target === record.target &&
			next.attributeName !== null &&
			(next.attributeName === visible || next.attributeName === local)
		) {
			out[out.length] = wrapRecord(next, next.attributeName, record.oldValue);
			i++;
			continue;
		}

		// a stripped attribute, whose real attribute never existed
		out[out.length] = wrapRecord(record, visible, record.oldValue);
	}

	return out;
}

export default function (client: ScramjetClient) {
	client.Intercept(class extends MutationObserver {
		@Constructor("MutationCallback")
		static konstructor(callback: MutationCallback) {
			if (typeof callback !== "function") {
				// let the native constructor raise its own TypeError
				return new this(callback as any);
			}

			return new this((records: MutationRecord[], observer: MutationObserver) => {
				const visible = filterRecords(records);
				if (visible.length === 0) return;

				Reflect_apply(callback, observer, [visible, observer]);
			});
		}

		observe(target: Node, options?: MutationObserverInit): void {
			if (
				options !== null &&
				(typeof options === "object" || typeof options === "function")
			) {
				// read attributeFilter once, in the position the native dictionary
				// conversion reads it, and make sure mirror writes are observed too
				const filter = (options as MutationObserverInit).attributeFilter;
				let effective: unknown = filter;
				if (Array_isArray(filter)) {
					const expanded: string[] = [];
					const seen = new _Set<unknown>();
					for (let i = 0; i < filter.length; i++) {
						const name = filter[i];
						if (!seen.has(name)) {
							seen.add(name);
							expanded[expanded.length] = name;
						}
						if (typeof name === "string") {
							const mirror = mirrorAttributeName(name);
							if (!seen.has(mirror)) {
								seen.add(mirror);
								expanded[expanded.length] = mirror;
							}
						}
					}
					effective = expanded;
				}

				const view = new Proxy(Object_create(null), {
					get(_target, key) {
						if (key === "attributeFilter") return effective;

						return Reflect_get(options as object, key, options);
					},
				});

				return super.observe(target, view);
			}

			return super.observe(target, options);
		}

		@Returns("sequence<MutationRecord>")
		takeRecords(): MutationRecord[] {
			return filterRecords(super.takeRecords());
		}
	});

	// MutationObserver's legacy alias is the same interface object in Chrome,
	// and shares its prototype - keep the alias in step with the interception
	const global = client.global as any;
	const alias = Object_getOwnPropertyDescriptor(global, "WebKitMutationObserver");
	if (
		alias &&
		alias.writable &&
		global.WebKitMutationObserver !== global.MutationObserver
	) {
		global.WebKitMutationObserver = global.MutationObserver;
	}
}
