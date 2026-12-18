import { ScramjetClient } from "@client/index";
import { entryFor } from "@client/shared/incumbency";
import { Tap } from "@/Tap";
import { iswindow } from "@client/entry";
import {
	Reflect_apply,
	Object_setPrototypeOf,
	_URL,
	Object_defineProperty,
	Object_getOwnPropertyDescriptor,
	Object_create,
	Symbol_iterator,
	Symbol_toStringTag,
	String,
	drain,
} from "@/shared/snapshot";

export function createLocationProxy(client: ScramjetClient, self: GlobalThis) {
	const Location = iswindow ? self.Location : self.WorkerLocation;
	// location cannot be Proxy()d
	const fakeLocation: any = {};
	Object_setPrototypeOf(fakeLocation, Location.prototype);
	// `constructor` comes from Location.prototype; an own copy would be a
	// fingerprint a real Location does not have.

	/**
	 * The URL the page's own relative URL resolves against: the entry settings
	 * object, which is the caller's realm, not the window whose location is
	 * being written. `parent.location.href = "flag.html"` from a frame resolves
	 * against the frame, and this proxy may well have been reached through the
	 * parent's.
	 *
	 * https://html.spec.whatwg.org/multipage/nav-history-apis.html#dom-location-href
	 */
	const entryBase = (): string => (entryFor(client) ?? client).meta.base.href;

	// for some reason it's on the object for Location and on the prototype for WorkerLocation??
	const descriptorSource = iswindow ? self.location : Location.prototype;
	const urlprops = [
		"protocol",
		"hash",
		"host",
		"hostname",
		"href",
		"origin",
		"pathname",
		"port",
		"search",
	];
	for (const prop of drain(urlprops)) {
		const native = Object_getOwnPropertyDescriptor(descriptorSource, prop);
		if (!native) continue;

		const desc: Partial<PropertyDescriptor> = {
			configurable: false,
			enumerable: true,
		};
		if (native.get) {
			desc.get = new Proxy(native.get, {
				apply() {
					return client.url[prop];
				},
			});
		}
		if (native.set) {
			desc.set = new Proxy(native.set, {
				apply(target, that, args) {
					if (prop === "href") {
						// special case
						client.url = new _URL(args[0], entryBase()).href;

						return;
					}
					if (prop === "hash") {
						// the real URL's fragment is the site's, as it was written
						// (see `rewriteUrl`), so the native setter's own steps are
						// the right ones - including doing nothing at all when the
						// fragment is unchanged
						self.location.hash = args[0];
						Tap.dispatch(
							client.hooks.lifecycle.navigate,
							{
								type: "hashchange",
							},
							{
								url: client.url.href,
							},
						);

						return;
					}
					const url = new _URL(client.url.href);
					url[prop] = args[0];
					client.url = url;
				},
			});
		}
		Object_defineProperty(fakeLocation, prop, desc);
	}

	// functions
	fakeLocation.toString = new Proxy(self.location.toString, {
		apply() {
			return client.url.href;
		},
	});

	if (self.location.valueOf)
		fakeLocation.valueOf = new Proxy(self.location.valueOf, {
			apply() {
				return fakeLocation;
			},
		});
	if (self.location.assign)
		fakeLocation.assign = new Proxy(self.location.assign, {
			apply(target, that, args) {
				args[0] = client.rewriteUrl(new _URL(args[0], entryBase()).href, {
					navigateType: "location",
				});
				Reflect_apply(target, self.location, args);
				Tap.dispatch(
					client.hooks.lifecycle.navigate,
					{
						type: "location",
					},
					{
						url: client.url.href,
					},
				);
			},
		});
	if (self.location.reload)
		fakeLocation.reload = new Proxy(self.location.reload, {
			apply(target, that, args) {
				Reflect_apply(target, self.location, args);
			},
		});
	if (self.location.replace)
		fakeLocation.replace = new Proxy(self.location.replace, {
			apply(target, that, args) {
				args[0] = client.rewriteUrl(new _URL(args[0], entryBase()).href, {
					navigateType: "location",
				});
				Reflect_apply(target, self.location, args);

				Tap.dispatch(
					client.hooks.lifecycle.navigate,
					{
						type: "location",
					},
					{
						url: client.url.href,
					},
				);
			},
		});

	// ancestorOrigins: the origins of the ancestor frames. The proxy puts every
	// frame on its own origin, so the browser's list is nothing but proxy
	// origins - a leak. Walk the scramjet-controlled parent chain instead and
	// report each ancestor's real origin, nearest first (as Blink does).
	const ancestorOrigins = () => {
		const origins: string[] = [];
		let current: ScramjetClient = client;
		for (;;) {
			const parent = current.parentFrame();
			if (typeof parent !== "object") break;
			origins.push(parent.url.origin);
			current = parent;
		}

		const list: any = {};
		const DOMStringList = (self as any).DOMStringList;
		// The native DOMStringList members check for internal slots this object
		// does not have, so they get overridden one prototype level up: the
		// object still looks like a DOMStringList, but its members work. The
		// prototype is always ours, so the object's own keys are the indexes
		// alone - what a native list has.
		const proto = DOMStringList ? Object_create(DOMStringList.prototype) : {};
		Object_setPrototypeOf(list, proto);
		if (!DOMStringList)
			Object_defineProperty(proto, Symbol_toStringTag, {
				value: "DOMStringList",
				configurable: true,
			});
		for (let i = 0; i < origins.length; i++)
			Object_defineProperty(list, i, {
				value: origins[i],
				enumerable: true,
				configurable: true,
			});
		Object_defineProperty(proto, "length", {
			get() {
				return origins.length;
			},
			enumerable: true,
			configurable: true,
		});
		Object_defineProperty(proto, "item", {
			value(i: number) {
				return origins[i] ?? null;
			},
			enumerable: true,
			configurable: true,
		});
		Object_defineProperty(proto, "contains", {
			value(s: string) {
				return origins.indexOf(String(s)) !== -1;
			},
			enumerable: true,
			configurable: true,
		});
		Object_defineProperty(proto, Symbol_iterator, {
			value: function* () {
				yield* origins;
			},
			enumerable: false,
			configurable: true,
		});

		return list;
	};

	if (iswindow) {
		const nativeAncestor = Object_getOwnPropertyDescriptor(
			descriptorSource,
			"ancestorOrigins",
		);
		const desc: Partial<PropertyDescriptor> = {
			configurable: false,
			enumerable: true,
			get: nativeAncestor?.get
				? new Proxy(nativeAncestor.get, {
						apply() {
							return ancestorOrigins();
						},
					})
				: ancestorOrigins,
		};
		Object_defineProperty(fakeLocation, "ancestorOrigins", desc);
	}

	return fakeLocation;
}
