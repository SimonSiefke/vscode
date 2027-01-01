/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestColorTheme } from '../../../../platform/theme/test/common/testThemeService.js';
import { ViewCursors } from '../../../browser/viewParts/viewCursors/viewCursors.js';
import { CursorChangeReason } from '../../../common/cursorEvents.js';
import { Selection } from '../../../common/core/selection.js';
import * as viewEvents from '../../../common/viewEvents.js';
import { ViewContext } from '../../../common/viewModel/viewContext.js';
import { testViewModel } from '../viewModel/testViewModel.js';

suite('ViewCursors', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('flat blinking hides and shows the cursors every 500ms for as long as the editor has focus', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
		try {
			testViewModel(['hello world'], { cursorBlinking: 'blink' }, (viewModel, model, configuration) => {
				const viewCursors = new ViewCursors(new ViewContext(configuration, new TestColorTheme(), viewModel));
				const layer = viewCursors.getDomNode().domNode;
				const cursor = layer.firstElementChild as HTMLElement;
				const isHidden = () => layer.style.opacity === ViewCursors.FLAT_BLINK_HIDDEN_OPACITY;
				try {
					viewCursors.onFocusChanged(new viewEvents.ViewFocusChangedEvent(true));
					assert.ok(layer.classList.contains('cursor-flat-blink'));
					const states = [isHidden()];
					for (let i = 0; i < 100; i++) {
						clock.tick(ViewCursors.BLINK_INTERVAL);
						states.push(isHidden());
					}
					assert.deepStrictEqual(states, states.map((_, i) => i % 2 === 1));
					// Blinking leaves the visibility of the cursor itself alone.
					assert.strictEqual(cursor.style.visibility, 'inherit');

					const selection = new Selection(1, 3, 1, 3);
					viewCursors.onCursorStateChanged(new viewEvents.ViewCursorStateChangedEvent([selection], [selection], CursorChangeReason.Explicit));
					assert.strictEqual(isHidden(), false);
					clock.tick(ViewCursors.BLINK_INTERVAL - 1);
					assert.strictEqual(isHidden(), false);
					clock.tick(1);
					assert.strictEqual(isHidden(), true);

					viewCursors.onFocusChanged(new viewEvents.ViewFocusChangedEvent(false));
					assert.strictEqual(isHidden(), false);
					assert.strictEqual(layer.classList.contains('cursor-flat-blink'), false);
					assert.strictEqual(cursor.style.visibility, 'hidden');
					assert.strictEqual(clock.countTimers(), 0);
				} finally {
					viewCursors.dispose();
				}
			});
		} finally {
			clock.restore();
		}
	});
});
