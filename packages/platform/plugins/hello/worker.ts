// The hello plugin's worker facet: the greeting state lives in a persisted document inside the session worker's
// own store, so it survives worker restarts and server restarts (the kit reopens the same store).

import {
	defineDocument,
	defineFacet,
	int,
	local,
	method,
	obj,
	str,
} from "@earendil-works/a-coder-platform/v1";
import { Hello } from "./contract.ts";

const Greeting = defineDocument("acoder.hello.greeting", {
	schema: obj({ count: int(), last: str() }),
	version: 1,
	initial: () => ({ count: 0, last: "" }),
	persist: true,
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 20,
});

/** One store per worker: the persisted document needs a stable identity with empty params. */
const Store = local("acoder.hello.store", {
	version: 1,
	params: {},
	members: {
		count: int(),
		last: str(),
		greet: method(obj({ name: str() }), str()),
	},
});

export default defineFacet((host) => {
	host.serve(Store, (_params, self) => {
		const greeting = self.document(Greeting);
		return {
			count: self.derive([greeting], ([value]) => value.count),
			last: self.derive([greeting], ([value]) => value.last),
			greet: async ({ name }, ctx) => {
				const message = `Hello, ${name}!`;
				await greeting.change((draft) => {
					draft.count += 1;
					draft.last = message;
				}, ctx);
				return message;
			},
		};
	});
	host.serve(Hello, (_params, _principal, self) => {
		const store = self.get(Store, {});
		return {
			count: self.derive([store.count], ([count]) => count),
			last: self.derive([store.last], ([last]) => last),
			greet: (args, ctx) => store.greet(args, ctx),
		};
	});
});
