// From the rounds to one line for each request and variant, and what the statements of a request say.
import type { Cost, LoadResult } from '../load/index.js';

export interface Round {
	load: LoadResult;
	cost: Cost;
}

/** The median of the rounds, and the lowest and the highest. */
export interface Value {
	median: number;
	min: number;
	max: number;
}

export interface Row {
	request: string;
	variant: string;
	rps: Value;
	/** Milliseconds, as are all times here. */
	p50: Value;
	p95: Value;
	p99: Value;
	/** The CPU time of one request. */
	cpu: Value;
	/** Bytes. */
	rss: Value;
	/** How late a timer came: while a statement runs, every other request waits. */
	loopP99: Value;
	loopMax: Value;
	/** SQL statements for a request. */
	statements: Value;
	generatorBusy: number;
	rounds: number;
	/** With errors, or a rate that was not held, the times of the row mean nothing. */
	valid: boolean;
}

/** One statement as it ran. */
export interface Statement {
	sql: string;
	ms: number;
	plan: string[];
}

/** The statements of one request, the same ones together. */
export interface Listed {
	count: number;
	/** Of one request on a computer that may do other things: to tell 1 ms from 1 s, and for nothing else. */
	ms: number;
	statements: { sql: string; times: number; ms: number; plan: string[]; reads: string[] }[];
}

export function medianOf(values: number[]): Value {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length / 2;
	const median = Number.isInteger(middle) ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[Math.floor(middle)];
	return { median, min: sorted[0], max: sorted[sorted.length - 1] };
}

/** Some requests of a rate may wait when the time is up, as at any moment. */
export const isValid = ({ errors, generator, total }: LoadResult) =>
	errors === 0 && (generator.behind ?? 0) <= total.count / 100;

export function rowOf(request: string, variant: string, rounds: Round[]): Row {
	const over = (get: (round: Round) => number) => medianOf(rounds.map(get));
	const each = (total: number, { load }: Round) => (load.total.count ? total / load.total.count : 0);
	return {
		request,
		variant,
		rps: over(({ load }) => load.total.rps),
		p50: over(({ load }) => load.total.latency.p50),
		p95: over(({ load }) => load.total.latency.p95),
		p99: over(({ load }) => load.total.latency.p99),
		cpu: over((round) => each(round.cost.cpu, round)),
		rss: over(({ cost }) => cost.rss),
		loopP99: over(({ cost }) => cost.eventLoopDelay.p99),
		loopMax: over(({ cost }) => cost.eventLoopDelay.max),
		statements: over((round) => each(round.cost.counters.statements ?? 0, round)),
		rounds: rounds.length,
		valid: rounds.every(({ load }) => isValid(load)),
		generatorBusy: Math.max(...rounds.map(({ load }) => load.generator.busy ?? 0)),
	};
}

/** `1234 ±5%`: half of the way from the lowest round to the highest. */
function show({ median, min, max }: Value, digits: number, divide = 1): string {
	const spread = median ? ((max - min) / 2 / median) * 100 : 0;
	return `${(median / divide).toFixed(digits)} ±${spread.toFixed(0)}%`;
}

/**
 * How a variant compares with the first one of the same request. Rounds that overlap show no difference, whatever
 * their medians say.
 */
function against(row: Row, base: Row): string {
	if (!row.valid || !base.valid) return 'INVALID';
	if (row === base) return 'base';
	if (row.rounds < 3) return 'too few rounds';
	const overlap = row.rps.min <= base.rps.max && base.rps.min <= row.rps.max;
	const by = (row.rps.median / base.rps.median - 1) * 100;
	return overlap ? 'no difference' : `${by > 0 ? '+' : ''}${by.toFixed(0)}% req/s`;
}

export function table(rows: Row[]): string {
	const head =
		'request|variant|req/s|p50 ms|p95 ms|p99 ms|CPU ms|RSS MB|loop p99 ms|loop max ms|SQL|against the first'.split('|');
	const lines = rows.map((row) => [
		row.request,
		row.variant,
		show(row.rps, 0),
		show(row.p50, 2),
		show(row.p95, 2),
		show(row.p99, 2),
		show(row.cpu, 3),
		show(row.rss, 0, 1024 * 1024),
		show(row.loopP99, 1),
		show(row.loopMax, 1),
		row.statements.median.toFixed(1),
		against(row, rows.find((other) => other.request === row.request)!),
	]);
	return [head, head.map(() => '---'), ...lines].map((line) => `| ${line.join(' | ')} |`).join('\n');
}

/** What a plan reads whole or sorts without an index. `tables` are the real tables, without the virtual ones. */
export function readsOf(plan: string[], tables: Set<string>): string[] {
	return plan.filter((detail) => {
		const scanned = /^SCAN (\w+)$/.exec(detail)?.[1];
		return (scanned !== undefined && tables.has(scanned)) || /TEMP B-TREE FOR .*ORDER BY/.test(detail);
	});
}

export function listedOf(ran: Statement[], tables: Set<string>): Listed {
	const found = new Map<string, Listed['statements'][number]>();
	for (const { sql, ms, plan } of ran) {
		const one = found.get(sql) ?? { sql, times: 0, ms: 0, plan, reads: readsOf(plan, tables) };
		one.times++;
		one.ms += ms;
		found.set(sql, one);
	}
	return { count: ran.length, ms: ran.reduce((sum, one) => sum + one.ms, 0), statements: [...found.values()] };
}

/** The lines worth reading: whole tables, sorts, the same statement many times, and what holds up the others. */
export function findings(name: string, listed: Listed, onPurpose?: string): string[] {
	return listed.statements.flatMap(({ sql, times, ms, reads }) => {
		const what = [
			...reads.map((detail) => (onPurpose ? `${detail} (on purpose: ${onPurpose})` : detail)),
			...(times >= 5 ? [`ran ${times} times`] : []),
			...(ms >= 20 ? [`held up the process for about ${Math.round(ms)} ms`] : []),
		];
		return what.length ? [`${name}: ${what.join('; ')}\n    ${sql.slice(0, 220)}`] : [];
	});
}
