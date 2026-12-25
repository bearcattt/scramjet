import { ScramjetClient } from "@client/index";
import { Tap } from "@/Tap";
import { iswindow } from "@client/entry";
import { idlUSVString } from "@client/webidl";
import {
	Reflect_apply,
	Object_setPrototypeOf,
	_URL,
	Object_defineProperty,
	Object_getOwnPropertyDescriptor,
	TypeError,
	drain,
} from "@/shared/snapshot";

export function createLocationProxy(client: ScramjetClient, self: GlobalThis) {
	const Location = iswindow ? self.Location : self.WorkerLocation;
	// location cannot be Proxy()d
	const fakeLocation: any = {};
	Object_setPrototypeOf(fakeLocation, Location.prototype);

	// for some reason it's on the object for Location and on the prototype for WorkerLocation??
	const descriptorSource = iswindow ? self.location : Location.prototype;

	// Location has an own ancestorOrigins getter (WorkerLocation does not).
	// Keep it an own property like the native, but answer through the real
	// Location so the native brand check passes.
	const ancestorOriginsGetter = Object_getOwnPropertyDescriptor(
		descriptorSource,
		"ancestorOrigins"
	)?.get;
	if (ancestorOriginsGetter) {
		const ancestorOriginsDescriptor = Object_getOwnPropertyDescriptor(
			descriptorSource,
			"ancestorOrigins"
		)!;
		Object_defineProperty(fakeLocation, "ancestorOrigins", {
			get: new Proxy(ancestorOriginsGetter, {
				apply(target, _that, args) {
					return Reflect_apply(target, self.location, args);
				},
			}),
			enumerable: ancestorOriginsDescriptor.enumerable ?? true,
			configurable: ancestorOriginsDescriptor.configurable ?? false,
		});
	}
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
						client.url = idlUSVString(args[0]);

						return;
					}
					if (prop === "hash") {
						// the real URL's fragment is the site's, as it was written
						// (see `rewriteUrl`), so the native setter's own steps are
						// the right ones - including doing nothing at all when the
						// fragment is unchanged
						const before = client.url.href;
						self.location.hash = args[0];
						// the spec's setter returns early when the fragment did
						// not change; dispatching anyway would report a
						// navigation that never happened
						if (client.url.href !== before) {
							Tap.dispatch(
								client.hooks.lifecycle.navigate,
								{
									type: "hashchange",
								},
								{
									url: client.url.href,
								}
							);
						}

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
	Object_defineProperty(fakeLocation, "toString", {
		value: new Proxy(self.location.toString, {
			apply() {
				return client.url.href;
			},
		}),
		writable: true,
		enumerable: false,
		configurable: true,
	});

	if (self.location.valueOf) {
		Object_defineProperty(fakeLocation, "valueOf", {
			value: new Proxy(self.location.valueOf, {
				apply() {
					return fakeLocation;
				},
			}),
			writable: true,
			enumerable: false,
			configurable: true,
		});
	}
	if (self.location.assign)
		fakeLocation.assign = new Proxy(self.location.assign, {
			apply(target, that, args) {
				if (args.length === 0) {
					throw new TypeError(
						"Failed to execute 'assign' on 'Location': 1 argument required, but only 0 present."
					);
				}
				args[0] = client.rewriteUrl(idlUSVString(args[0]), {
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
					}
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
				if (args.length === 0) {
					throw new TypeError(
						"Failed to execute 'replace' on 'Location': 1 argument required, but only 0 present."
					);
				}
				args[0] = client.rewriteUrl(idlUSVString(args[0]), {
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
					}
				);
			},
		});

	// TODO: ancestorOrigins

	return fakeLocation;
}
