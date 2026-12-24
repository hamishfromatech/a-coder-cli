// Who someone is in the A-Coder platform. Principals are strict JSON: the owner link, the owner token file and
// device pairing all keep the owner as JSON so the same person matches across restarts and devices.

export type PlatformPrincipal =
	| { readonly kind: "server" }
	| { readonly kind: "owner" }
	| { readonly kind: "worker"; readonly session: string }
	| { readonly kind: "user"; readonly id: string; readonly name: string };
