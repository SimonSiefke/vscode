/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onUnexpectedError } from './errors.js';
import { IDisposable } from './lifecycle.js';

/**
 * The largest delay (in milliseconds) a single native timer can represent.
 */
const MAX_NATIVE_DELAY = 2 ** 31 - 1;

/**
 * A native timer can fire slightly before the requested time because timer
 * clocks round to whole milliseconds, so entries within this margin are due.
 */
const DUE_TOLERANCE = 1;

export interface ITimerSchedulerHost {
	setTimeout(callback: () => void, delay: number): unknown;
	clearTimeout(handle: unknown): void;
	now(): number;
}

interface ITimerEntry {
	deadline: number;
	sequence: number;
	/** Cleared when the entry is cancelled, and when a timeout has run. */
	callback: (() => void) | undefined;
	/** Set for repeating entries. */
	readonly interval: number | undefined;
	/** Position in the heap, or -1 when the entry is not queued. */
	index: number;
}

function toDelay(value: number): number {
	const delay = Number(value);
	// Like native timers: negative, NaN and infinite delays run as soon as possible.
	return delay > 0 && delay !== Number.POSITIVE_INFINITY ? delay : 0;
}

/**
 * Runs any number of timeouts and intervals on top of a single native timer.
 *
 * Pending entries are kept in a min-heap ordered by deadline, and by creation
 * order for equal deadlines like native timers. Only the earliest deadline
 * has a native timer: after a timeout of 10s and one of 20s, only the 10s
 * timer exists, and when it fires the next one is armed for the remaining 10s.
 * An earlier request re-arms the native timer, so a timeout of 0 still runs
 * in the next timer task.
 *
 * Entries that are due when the native timer fires run in the same task, in
 * deadline order. An entry scheduled while they run, including the next run
 * of an interval, waits for a later task, as it would with native timers.
 */
export class TimerScheduler {

	private readonly heap: ITimerEntry[] = [];
	private sequence = 0;
	private nativeHandle: unknown = undefined;
	private armedDeadline = Number.POSITIVE_INFINITY;

	constructor(private readonly host: ITimerSchedulerHost) { }

	/**
	 * The number of pending timeouts and intervals.
	 */
	get size(): number {
		return this.heap.length;
	}

	/**
	 * Whether a native timer is currently armed.
	 */
	get isArmed(): boolean {
		return this.nativeHandle !== undefined;
	}

	/**
	 * Runs `callback` once after `delay` milliseconds. Dispose the result to
	 * cancel it.
	 */
	setTimeout(callback: () => void, delay: number): IDisposable {
		return this.add(callback, toDelay(delay), undefined);
	}

	/**
	 * Runs `callback` every `interval` milliseconds. Dispose the result to
	 * cancel it.
	 */
	setInterval(callback: () => void, interval: number): IDisposable {
		const delay = toDelay(interval);
		return this.add(callback, delay, delay);
	}

	private add(callback: () => void, delay: number, interval: number | undefined): IDisposable {
		const entry: ITimerEntry = {
			deadline: this.host.now() + delay,
			sequence: 0,
			callback,
			interval,
			index: -1,
		};
		this.insert(entry);
		return {
			dispose: () => this.cancel(entry)
		};
	}

	private insert(entry: ITimerEntry): void {
		entry.sequence = this.sequence++;
		entry.index = this.heap.length;
		this.heap.push(entry);
		this.siftUp(entry.index);
		if (entry.index === 0) {
			this.arm();
		}
	}

	private cancel(entry: ITimerEntry): void {
		entry.callback = undefined;
		if (entry.index === -1) {
			return;
		}
		this.removeAt(entry.index);
		if (this.heap.length === 0) {
			this.disarm();
		}
		// When the earliest entry is removed, the armed timer fires early and
		// re-arms for the next entry. This avoids clearing and setting a native
		// timer each time the earliest timeout is cancelled and set again.
	}

	private arm(): void {
		const first = this.heap[0];
		if (!first) {
			this.disarm();
			return;
		}
		if (this.nativeHandle !== undefined && this.armedDeadline <= first.deadline) {
			return;
		}
		this.disarm();
		const delay = Math.min(Math.max(0, first.deadline - this.host.now()), MAX_NATIVE_DELAY);
		this.armedDeadline = first.deadline;
		this.nativeHandle = this.host.setTimeout(this.onNativeTimeout, delay);
	}

	private disarm(): void {
		if (this.nativeHandle !== undefined) {
			this.host.clearTimeout(this.nativeHandle);
			this.nativeHandle = undefined;
		}
		this.armedDeadline = Number.POSITIVE_INFINITY;
	}

	private readonly onNativeTimeout = (): void => {
		this.nativeHandle = undefined;
		this.armedDeadline = Number.POSITIVE_INFINITY;

		const now = this.host.now();
		const lastSequence = this.sequence;
		try {
			while (this.heap.length > 0) {
				const entry = this.heap[0];
				if (entry.deadline - now >= DUE_TOLERANCE || entry.sequence >= lastSequence) {
					break;
				}
				this.removeAt(0);
				const callback = entry.callback;
				if (entry.interval === undefined) {
					entry.callback = undefined;
				}
				try {
					callback?.();
				} catch (error) {
					onUnexpectedError(error);
				}
				if (entry.interval !== undefined && entry.callback !== undefined && entry.index === -1) {
					// Keep the cadence of the interval, but do not catch up on missed runs.
					const next = entry.deadline + entry.interval;
					entry.deadline = next > now ? next : now + entry.interval;
					this.insert(entry);
				}
			}
		} finally {
			this.arm();
		}
	};

	//#region min-heap

	private isBefore(a: ITimerEntry, b: ITimerEntry): boolean {
		return a.deadline < b.deadline || (a.deadline === b.deadline && a.sequence < b.sequence);
	}

	private removeAt(index: number): void {
		const heap = this.heap;
		heap[index].index = -1;
		const last = heap.pop()!;
		if (index === heap.length) {
			return;
		}
		heap[index] = last;
		last.index = index;
		if (index > 0 && this.isBefore(last, heap[(index - 1) >> 1])) {
			this.siftUp(index);
		} else {
			this.siftDown(index);
		}
	}

	private siftUp(index: number): void {
		const heap = this.heap;
		const entry = heap[index];
		while (index > 0) {
			const parentIndex = (index - 1) >> 1;
			const parent = heap[parentIndex];
			if (!this.isBefore(entry, parent)) {
				break;
			}
			heap[index] = parent;
			parent.index = index;
			index = parentIndex;
		}
		heap[index] = entry;
		entry.index = index;
	}

	private siftDown(index: number): void {
		const heap = this.heap;
		const length = heap.length;
		const entry = heap[index];
		while (true) {
			const leftIndex = 2 * index + 1;
			if (leftIndex >= length) {
				break;
			}
			const rightIndex = leftIndex + 1;
			const childIndex = rightIndex < length && this.isBefore(heap[rightIndex], heap[leftIndex]) ? rightIndex : leftIndex;
			const child = heap[childIndex];
			if (!this.isBefore(child, entry)) {
				break;
			}
			heap[index] = child;
			child.index = index;
			index = childIndex;
		}
		heap[index] = entry;
		entry.index = index;
	}

	//#endregion
}
