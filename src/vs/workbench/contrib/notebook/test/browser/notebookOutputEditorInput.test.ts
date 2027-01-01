/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { IReference } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastDeepPartial, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NotebookOutputEditorInput } from '../../browser/outputEditor/notebookOutputEditorInput.js';
import { IResolvedNotebookEditorModel } from '../../common/notebookCommon.js';
import { INotebookEditorModelResolverService } from '../../common/notebookEditorModelResolverService.js';

suite('NotebookOutputEditorInput', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createInput() {
		const resolved = new DeferredPromise<void>();
		const released = { count: 0 };
		const input = store.add(new NotebookOutputEditorInput(URI.file('/test.ipynb'), 0, undefined, 0, upcastPartial<INotebookEditorModelResolverService>({
			resolve: async (): Promise<IReference<IResolvedNotebookEditorModel>> => {
				await resolved.p;
				return {
					object: upcastDeepPartial<IResolvedNotebookEditorModel>({ notebook: { cells: [{ uri: URI.file('/cell'), outputs: [{ outputId: 'output' }] }] } }),
					dispose: () => released.count++
				};
			}
		})));
		return { input, resolved, released };
	}

	test('releases the notebook when disposed', async () => {
		const { input, resolved, released } = createInput();
		resolved.complete();
		await input.resolve();
		await input.resolve();
		const releasedWhileOpen = released.count;
		input.dispose();
		assert.deepStrictEqual({ releasedWhileOpen, releasedAfterDispose: released.count }, { releasedWhileOpen: 0, releasedAfterDispose: 1 });
	});

	test('releases the notebook when disposed while resolving', async () => {
		const { input, resolved, released } = createInput();
		const model = input.resolve();
		input.dispose();
		resolved.complete();
		assert.deepStrictEqual({ model: await model, released: released.count }, { model: null, released: 1 });
	});

	test('keeps one notebook reference for concurrent calls', async () => {
		const { input, resolved, released } = createInput();
		const models = Promise.all([input.resolve(), input.resolve()]);
		resolved.complete();
		await models;
		const releasedWhileOpen = released.count;
		input.dispose();
		assert.deepStrictEqual({ releasedWhileOpen, releasedAfterDispose: released.count }, { releasedWhileOpen: 1, releasedAfterDispose: 2 });
	});
});
