// The hello plugin's remote contract: one object per session id, served by that session's worker. The server route
// reaches it through the app kit's route to the session worker, so this also proves the server → worker leg.

import { int, method, obj, remote, Session, str } from "@earendil-works/a-coder-platform/v1";

export const Hello = remote("acoder.hello", {
	version: 1,
	params: { id: str() },
	hostAddress: ({ id }) => Session({ id }),
	state: { count: int(), last: str() },
	methods: {
		/** Greets `name`, bumps the counter and returns the greeting. */
		greet: method(obj({ name: str() }), str()),
	},
});
