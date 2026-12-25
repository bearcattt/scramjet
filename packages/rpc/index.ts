export type RpcDescription = {
	[method: string]: [args: any, returnType: any] | [args: any] | [];
};

const hasOwn = Object.prototype.hasOwnProperty;

export type MethodsDefinition<Description extends RpcDescription> = {
	[Method in keyof Description]: (
		...args: Description[Method] extends [infer A, ...any[]] ? [A] : []
	) => Description[Method] extends [any, infer R]
		? Promise<[R, Transferable[]]>
		: Promise<void>;
};

export class RpcHelper<
	Local extends RpcDescription,
	Remote extends RpcDescription,
> {
	counter: number = 0;
	promiseCallbacks: Map<
		number,
		{ resolve: (value: any) => void; reject: (reason?: any) => void }
	> = new Map();
	constructor(
		private methods: MethodsDefinition<Local>,
		private id: string,
		private sendRaw: (data: any, transfer: Transferable[]) => void
	) {}

	recieve(data: any) {
		if (data === undefined || data === null || typeof data !== "object") return;
		const dt = data[this.id];
		if (dt === undefined || dt === null || typeof dt !== "object") return;

		const type = dt.$type;

		if (type === "response") {
			const token = dt.$token;
			const data = dt.$data;
			const error = dt.$error;
			const cb = this.promiseCallbacks.get(token);
			if (!cb) return;
			this.promiseCallbacks.delete(token);
			if (error !== undefined) {
				cb.reject(new Error(error));
			} else {
				cb.resolve(data);
			}
		} else if (type === "request") {
			const method = dt.$method;
			// the method name comes off the wire: only own functions defined on
			// `methods` are callable, not `toString` / `constructor` / `__proto__`
			if (
				typeof method !== "string" ||
				!hasOwn.call(this.methods, method) ||
				typeof (this.methods as any)[method] !== "function"
			) {
				this.sendRaw(
					{
						[this.id]: {
							$type: "response",
							$token: dt.$token,
							$error: `Unknown RPC method: ${String(method)}`,
						},
					},
					[]
				);
				return;
			}
			const args = dt.$args as Local[typeof method] extends [infer A, ...any[]]
				? A
				: undefined;
			Promise.resolve()
				.then(() => (this.methods[method as keyof Local] as any)(args))
				.then((r: any) => {
					this.sendRaw(
						{
							[this.id]: {
								$type: "response",
								$token: dt.$token,
								$data: r?.[0],
							},
						},
						r?.[1] ?? []
					);
				})
				.catch((err: any) => {
					console.error(err);
					this.sendRaw(
						{
							[this.id]: {
								$type: "response",
								$token: dt.$token,
								$error: err?.toString() || "Unknown error",
							},
						},
						[]
					);
				});
		}
	}

	/** Correctly-spelled alias for {@link recieve}. */
	receive(data: any) {
		this.recieve(data);
	}

	call<Method extends keyof Remote>(
		method: Method,
		args: Remote[Method][0],
		transfer: Transferable[] = []
	): Promise<Remote[Method][1]> {
		const token = this.counter++;
		return new Promise((resolve, reject) => {
			this.promiseCallbacks.set(token, { resolve, reject });
			try {
				this.sendRaw(
					{
						[this.id]: {
							$type: "request",
							$method: method,
							$args: args,
							$token: token,
						},
					},
					transfer
				);
			} catch (err) {
				// a failed postMessage must not leave a pending entry behind
				this.promiseCallbacks.delete(token);
				reject(err);
			}
		});
	}
}
