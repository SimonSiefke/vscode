/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { withTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { Range } from '../../../../common/core/range.js';
import { ReferencesModel } from '../../browser/referencesModel.js';
import { ctxHasSymbols, SymbolNavigationService } from '../../browser/symbolNavigation.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';

suite('SymbolNavigationService', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes the previous state when navigating again', () => {
		withTestCodeEditor(['one', 'two', 'three'], {}, (editor, _viewModel, instantiationService) => {
			const uri = editor.getModel()!.uri;
			const references = new ReferencesModel([
				{ uri, range: new Range(1, 1, 1, 4) },
				{ uri, range: new Range(2, 1, 2, 4) },
			], 'title');
			const hasSymbols = () => ctxHasSymbols.getValue(instantiationService.get(IContextKeyService));
			const service = instantiationService.createInstance(SymbolNavigationService);

			service.put(references.references[0]);
			service.put(references.references[1]);
			const before = hasSymbols();
			service.reset();

			assert.deepStrictEqual({ before, after: hasSymbols() }, { before: true, after: false });
			references.dispose();
		});
	});
});
