import { describe, expect, it } from 'vitest';
import { apiUrlOf, fromEnv, portOf } from './env.ts';

describe('settings from the environment', () => {
	it('count an empty variable as unset', () => {
		expect(fromEnv('A', { A: '' })).toBeUndefined();
		expect(fromEnv('A', {})).toBeUndefined();
		expect(fromEnv('A', { A: 'x' })).toBe('x');
	});

	it('take the port from the flag, then PORT, then 4000, skipping what is empty', () => {
		expect(portOf('8080', { PORT: '9000' })).toBe(8080);
		expect(portOf(undefined, { PORT: '9000' })).toBe(9000);
		expect(portOf(undefined, { PORT: '' })).toBe(4000);
		expect(portOf('', {})).toBe(4000);
		expect(portOf('abc', {})).toBeNaN();
		expect(portOf('65535', {})).toBe(65535);
		expect(portOf('70000', {})).toBeNaN();
		expect(portOf(undefined, { PORT: '65536' })).toBeNaN();
	});

	it('strip trailing slashes from the address of the API, and fall back to this computer', () => {
		expect(apiUrlOf('https://cms.example.com/', 4000)).toBe('https://cms.example.com');
		expect(apiUrlOf('https://cms.example.com//', 4000)).toBe('https://cms.example.com');
		expect(apiUrlOf('https://cms.example.com/base', 4000)).toBe('https://cms.example.com/base');
		expect(apiUrlOf('', 8080)).toBe('http://127.0.0.1:8080');
		expect(apiUrlOf(undefined, 8080)).toBe('http://127.0.0.1:8080');
	});
});
