/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { errorHandler, setUnexpectedErrorHandler } from '../../common/errors.js';
import { ITimerSchedulerHost, TimerScheduler } from '../../common/timerScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from './utils.js';

/**
 * A manual clock with native-like timers: each timer runs in its own task,
 * in deadline order and then creation order.
 */
class TestTimerHost implements ITimerSchedulerHost {

	time = 0;
	nativeTaskCount = 0;
	private nextHandle = 1;
	private readonly timers = new Map<number, { readonly at: number; readonly callback: () => void }>();

	get activeNativeTimers(): number {
		return this.timers.size;
	}

	setTimeout(callback: () => void, delay: number): unknown {
		const handle = this.nextHandle++;
		this.timers.set(handle, { at: this.time + delay, callback });
		return handle;
	}

	clearTimeout(handle: unknown): void {
		this.timers.delete(handle as number);
	}

	now(): number {
		return this.time;
	}

	advance(ms: number): void {
		const end = this.time + ms;
		while (true) {
			let next: [number, { readonly at: number; readonly callback: () => void }] | undefined;
			for (const entry of this.timers) {
				if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) {
					next = entry;
				}
			}
			if (!next) {
				break;
			}
			this.timers.delete(next[0]);
			this.time = Math.max(this.time, next[1].at);
			this.nativeTaskCount++;
			next[1].callback();
		}
		this.time = end;
	}
}

suite('TimerScheduler', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let host: TestTimerHost;
	let scheduler: TimerScheduler;
	let calls: string[];

	setup(() => {
		host = new TestTimerHost();
		scheduler = new TimerScheduler(host);
		calls = [];
	});

	test('arms a single native timer for the earliest deadline', () => {
		scheduler.setTimeout(() => calls.push('20s'), 20_000);
		scheduler.setTimeout(() => calls.push('10s'), 10_000);
		scheduler.setTimeout(() => calls.push('30s'), 30_000);
		assert.strictEqual(host.activeNativeTimers, 1);

		host.advance(10_000);
		assert.deepStrictEqual(calls, ['10s']);
		assert.strictEqual(host.activeNativeTimers, 1);

		host.advance(10_000);
		assert.deepStrictEqual(calls, ['10s', '20s']);

		host.advance(10_000);
		assert.deepStrictEqual(calls, ['10s', '20s', '30s']);
		assert.strictEqual(host.activeNativeTimers, 0);
		assert.strictEqual(scheduler.size, 0);
	});

	test('an earlier timeout re-arms the native timer', () => {
		scheduler.setTimeout(() => calls.push('1000'), 1000);
		scheduler.setTimeout(() => calls.push('0'), 0);
		assert.strictEqual(host.activeNativeTimers, 1);

		host.advance(0);
		assert.deepStrictEqual(calls, ['0']);

		host.advance(1000);
		assert.deepStrictEqual(calls, ['0', '1000']);
	});

	test('runs timeouts with equal deadlines in creation order, in one native task', () => {
		scheduler.setTimeout(() => calls.push('a'), 5);
		scheduler.setTimeout(() => calls.push('b'), 5);
		scheduler.setTimeout(() => calls.push('c'), 5);

		host.advance(5);
		assert.deepStrictEqual(calls, ['a', 'b', 'c']);
		assert.strictEqual(host.nativeTaskCount, 1);
	});

	test('treats negative and NaN delays as 0', () => {
		scheduler.setTimeout(() => calls.push('later'), 1);
		scheduler.setTimeout(() => calls.push('negative'), -5);
		scheduler.setTimeout(() => calls.push('nan'), NaN);

		host.advance(0);
		assert.deepStrictEqual(calls, ['negative', 'nan']);
	});

	test('a timeout scheduled from a callback runs in a later native task', () => {
		scheduler.setTimeout(() => {
			calls.push('outer');
			scheduler.setTimeout(() => calls.push('inner'), 0);
		}, 0);

		host.advance(0);
		assert.deepStrictEqual(calls, ['outer', 'inner']);
		assert.strictEqual(host.nativeTaskCount, 2);
	});

	test('disposing cancels a timeout and clears the native timer once nothing is pending', () => {
		const first = scheduler.setTimeout(() => calls.push('first'), 100);
		const second = scheduler.setTimeout(() => calls.push('second'), 200);

		first.dispose();
		assert.strictEqual(host.activeNativeTimers, 1);
		second.dispose();
		assert.strictEqual(host.activeNativeTimers, 0);

		host.advance(1000);
		assert.deepStrictEqual(calls, []);
		first.dispose(); // disposing twice is a no-op
	});

	test('re-arms for the next deadline when the earliest timeout was cancelled', () => {
		const early = scheduler.setTimeout(() => calls.push('early'), 100);
		scheduler.setTimeout(() => calls.push('late'), 500);
		early.dispose();

		host.advance(100);
		assert.deepStrictEqual(calls, []);
		assert.strictEqual(host.activeNativeTimers, 1);

		host.advance(400);
		assert.deepStrictEqual(calls, ['late']);
		assert.strictEqual(host.activeNativeTimers, 0);
	});

	test('a timeout can cancel another timeout that is due in the same task', () => {
		let second: { dispose(): void } | undefined = undefined;
		scheduler.setTimeout(() => {
			calls.push('first');
			second?.dispose();
		}, 10);
		second = scheduler.setTimeout(() => calls.push('second'), 10);

		host.advance(10);
		assert.deepStrictEqual(calls, ['first']);
	});

	test('runs intervals until disposed, sharing the native timer with timeouts', () => {
		const interval = scheduler.setInterval(() => calls.push('interval'), 100);
		scheduler.setTimeout(() => calls.push('timeout'), 250);
		assert.strictEqual(host.activeNativeTimers, 1);

		host.advance(300);
		assert.deepStrictEqual(calls, ['interval', 'interval', 'timeout', 'interval']);
		assert.strictEqual(host.activeNativeTimers, 1);

		interval.dispose();
		assert.strictEqual(host.activeNativeTimers, 0);
		host.advance(1000);
		assert.deepStrictEqual(calls, ['interval', 'interval', 'timeout', 'interval']);
	});

	test('an interval can dispose itself from its callback', () => {
		let count = 0;
		const interval = scheduler.setInterval(() => {
			if (++count === 2) {
				interval.dispose();
			}
		}, 10);

		host.advance(100);
		assert.strictEqual(count, 2);
		assert.strictEqual(host.activeNativeTimers, 0);
		assert.strictEqual(scheduler.size, 0);
	});

	test('an interval does not catch up on missed runs', () => {
		scheduler.setInterval(() => calls.push(`${host.now()}`), 100);

		host.time = 350; // the native timer was delayed, e.g. by a blocked event loop
		host.advance(0);
		host.advance(100);
		assert.deepStrictEqual(calls, ['350', '450']);
		assert.strictEqual(scheduler.size, 1);
	});

	test('an error in one callback does not prevent the others from running', () => {
		const errors: unknown[] = [];
		const previousHandler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(error => errors.push(error));
		try {
			scheduler.setTimeout(() => { throw new Error('boom'); }, 10);
			scheduler.setTimeout(() => calls.push('after'), 10);

			host.advance(10);
			assert.deepStrictEqual(calls, ['after']);
			assert.deepStrictEqual(errors.map(error => (error as Error).message), ['boom']);
			assert.strictEqual(host.activeNativeTimers, 0);
		} finally {
			setUnexpectedErrorHandler(previousHandler);
		}
	});

	test('keeps heap order through many inserts and cancellations', () => {
		const disposables = [];
		const expected: number[] = [];
		for (let i = 0; i < 200; i++) {
			const delay = (i * 37) % 101;
			const disposable = scheduler.setTimeout(() => calls.push(`${i}`), delay);
			if (i % 3 === 0) {
				disposables.push(disposable);
			} else {
				expected.push(i);
			}
		}
		for (const disposable of disposables) {
			disposable.dispose();
		}
		host.advance(200);

		expected.sort((a, b) => ((a * 37) % 101) - ((b * 37) % 101) || a - b);
		assert.deepStrictEqual(calls, expected.map(i => `${i}`));
	});
});
