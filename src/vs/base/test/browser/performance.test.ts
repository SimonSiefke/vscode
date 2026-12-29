/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { inputLatency } from '../../browser/performance.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../common/utils.js';

suite('Browser performance', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const markNames = [
		'inputlatency/start',
		'keydown/start',
		'keydown/end',
		'input/start',
		'input/end',
		'render/start',
		'render/end',
		'inputlatency/end',
	];

	function getMarkCounts(): number[] {
		return markNames.map(name => performance.getEntriesByName(name, 'mark').length);
	}

	async function keyDown(): Promise<void> {
		inputLatency.onKeyDown();
		await Promise.resolve();
	}

	async function input(): Promise<void> {
		inputLatency.onBeforeInput();
		inputLatency.onInput();
		await Promise.resolve();
	}

	async function render(): Promise<void> {
		inputLatency.onRenderStart();
		await Promise.resolve();
	}

	/**
	 * Completes the sample started by the last keydown, records it on keyup and
	 * returns the number of samples recorded since the last call.
	 */
	async function completeSample(): Promise<number | undefined> {
		await input();
		await render();
		inputLatency.onKeyUp();
		return inputLatency.getAndClearMeasurements()?.sampleCount;
	}

	setup(() => {
		inputLatency.getAndClearMeasurements();
		performance.clearMarks();
		performance.clearMeasures();
	});

	test('clears an incomplete input latency sample before starting another', async () => {
		await keyDown();
		await keyDown();

		assert.deepStrictEqual(getMarkCounts(), [1, 1, 1, 0, 0, 0, 0, 0]);
		assert.deepStrictEqual({ sampleCount: await completeSample(), marks: getMarkCounts() }, { sampleCount: 1, marks: [0, 0, 0, 0, 0, 0, 0, 0] });
	});

	test('records a finished sample when the next keydown arrives before keyup', async () => {
		await keyDown();
		await input();
		await render();
		await keyDown();

		assert.deepStrictEqual({ sampleCount: inputLatency.getAndClearMeasurements()?.sampleCount, marks: getMarkCounts() }, { sampleCount: 1, marks: [1, 1, 1, 0, 0, 0, 0, 0] });
		assert.strictEqual(await completeSample(), 1);
	});

	test('clears input without a keydown before starting another sample', async () => {
		await input();
		await keyDown();

		assert.deepStrictEqual(getMarkCounts(), [1, 1, 1, 0, 0, 0, 0, 0]);
		assert.strictEqual(await completeSample(), 1);
	});
});
