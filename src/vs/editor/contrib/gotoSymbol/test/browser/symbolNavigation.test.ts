/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { withTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { Position } from '../../../../common/core/position.js';
import { Range } from '../../../../common/core/range.js';
import { ReferencesModel } from '../../browser/referencesModel.js';
import { ctxHasSymbols, SymbolNavigationService } from '../../browser/symbolNavigation.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';

suite('SymbolNavigationService', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes the previous state when navigating again', () => {
		withTestCodeEditor(['one', 'two', 'three'], {}, (editor, _viewModel, instantiationService) => {
			const { uri } = editor.getModel();
			const [first, second, third] = [1, 2, 3].map(line => ({ uri, range: new Range(line, 1, line, 4) }));
			const service = instantiationService.createInstance(SymbolNavigationService);

			service.put(new ReferencesModel([first, second], 'title').references[0]);
			service.put(new ReferencesModel([first, third], 'title').references[0]);
			// Line 3 is only a result of the second navigation, line 2 only of the first
			const hasSymbols = [3, 2].map(line => {
				editor.setPosition(new Position(line, 1));
				return ctxHasSymbols.getValue(instantiationService.get(IContextKeyService));
			});

			assert.deepStrictEqual(hasSymbols, [true, false]);
		});
	});
});
