/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { TestClipboardService } from '../../../../../../platform/clipboard/test/common/testClipboardService.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { IDetachedTerminalInstance, IDetachedXtermTerminal } from '../../../../terminal/browser/terminal.js';
import { TerminalFindWidget } from '../../browser/terminalFindWidget.js';

suite('TerminalFindWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps a single selection listener when it is revealed repeatedly', async () => {
		const onDidChangeSelection = store.add(new Emitter<void>());
		let searchCount = 0;
		let clearCount = 0;
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IClipboardService, new TestClipboardService());
		const widget = store.add(instantiationService.createInstance(TerminalFindWidget, upcastPartial<IDetachedTerminalInstance>({
			hasSelection: () => true,
			selection: 'needle',
			focus: () => { },
			getContribution: () => null,
			xterm: upcastPartial<IDetachedXtermTerminal>({
				onDidChangeSelection: onDidChangeSelection.event,
				onBeforeSearch: Event.None,
				onAfterSearch: Event.None,
				findPrevious: async () => { searchCount++; return true; },
				clearSearchDecorations: () => { },
				clearActiveSearchDecoration: () => { clearCount++; },
			}),
		})));

		for (let i = 0; i < 3; i++) {
			widget.reveal();
			await timeout(0);
			widget.hide();
		}
		clearCount = 0;
		onDidChangeSelection.fire();
		onDidChangeSelection.fire();

		assert.deepStrictEqual({ searchCount, clearCount }, { searchCount: 3, clearCount: 1 });
	});
});
