import { basicTest } from "../testcommon.ts";

export default [
	basicTest({
		name: "storage-access-request-resolves",
		scramjetOnly: true,
		js: `
			assertEqual(typeof document.hasStorageAccess, "function", "hasStorageAccess exists");
			assertEqual(await document.hasStorageAccess(), true, "hasStorageAccess resolves true");
			assertEqual(await document.requestStorageAccess(), undefined, "requestStorageAccess resolves");
			if (typeof document.requestStorageAccessFor === "function") {
				assertEqual(await document.requestStorageAccessFor(location.origin), undefined, "requestStorageAccessFor resolves");
			}
		`,
	}),
];
