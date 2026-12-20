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

	function primaryCursorVisibility(viewCursors: ViewCursors): string {
		return (viewCursors.getDomNode().domNode.firstElementChild as HTMLElement).style.visibility;
	}

	test('flat blinking stops after a while with the cursor visible and restarts when the cursor moves', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
		try {
			testViewModel(['hello world'], { cursorBlinking: 'blink' }, (viewModel, model, configuration) => {
				const viewCursors = new ViewCursors(new ViewContext(configuration, new TestColorTheme(), viewModel));
				try {
					viewCursors.onFocusChanged(new viewEvents.ViewFocusChangedEvent(true));
					assert.strictEqual(primaryCursorVisibility(viewCursors), 'inherit');

					clock.tick(ViewCursors.BLINK_INTERVAL);
					assert.strictEqual(primaryCursorVisibility(viewCursors), 'hidden');

					clock.tick((ViewCursors.BLINK_TOGGLE_COUNT - 1) * ViewCursors.BLINK_INTERVAL);
					assert.strictEqual(primaryCursorVisibility(viewCursors), 'inherit');
					assert.strictEqual(clock.countTimers(), 0);

					const selection = new Selection(1, 3, 1, 3);
					viewCursors.onCursorStateChanged(new viewEvents.ViewCursorStateChangedEvent([selection], [selection], CursorChangeReason.Explicit));
					clock.tick(ViewCursors.BLINK_INTERVAL);
					assert.strictEqual(primaryCursorVisibility(viewCursors), 'hidden');
				} finally {
					viewCursors.dispose();
				}
			});
		} finally {
			clock.restore();
		}
	});
});
