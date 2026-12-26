import type { EventLoopUtilityFunction } from 'node:perf_hooks';

// the compiler takes `performance` from the types of the browser here, which lack what Node adds
declare global {
	interface Performance {
		eventLoopUtilization: EventLoopUtilityFunction;
	}
}
