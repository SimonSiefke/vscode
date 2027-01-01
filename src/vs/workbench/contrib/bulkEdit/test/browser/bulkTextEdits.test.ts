/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IReference } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ResourceTextEdit } from '../../../../../editor/browser/services/bulkEditService.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IEditorWorkerService } from '../../../../../editor/common/services/editorWorker.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { IUndoRedoService, UndoRedoGroup } from '../../../../../platform/undoRedo/common/undoRedo.js';
import { BulkTextEdits } from '../../browser/bulkTextEdits.js';

suite('BulkTextEdits', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('releases the resolved models when another model cannot be resolved', async () => {
		const fast = URI.file('/project/fast.txt');
		const missing = URI.file('/project/missing.txt');
		const slow = URI.file('/project/slow.txt');
		const slowFile = new DeferredPromise<void>();
		const released: string[] = [];

		const textModelService = new class extends mock<ITextModelService>() {
			override async createModelReference(resource: URI): Promise<IReference<IResolvedTextEditorModel>> {
				if (resource.path === missing.path) {
					throw new Error('file not found');
				}
				if (resource.path === slow.path) {
					await slowFile.p;
				}
				const textEditorModel = store.add(createTextModel('hello', null, undefined, resource));
				return {
					object: upcastPartial<IResolvedTextEditorModel>({ textEditorModel }),
					dispose: () => released.push(resource.path)
				};
			}
		};

		const bulkTextEdits = new BulkTextEdits(
			'label', 'code', undefined, new UndoRedoGroup(), undefined, { report: () => { } }, CancellationToken.None,
			[fast, missing, slow].map(resource => new ResourceTextEdit(resource, { range: new Range(1, 1, 1, 1), text: 'a' })),
			true, true,
			new class extends mock<IEditorWorkerService>() { },
			new class extends mock<IModelService>() { },
			textModelService,
			new class extends mock<IUndoRedoService>() { }
		);

		// the error does not wait for the slow file
		await assert.rejects(bulkTextEdits.apply(), /file not found/);
		slowFile.complete();
		await timeout(0);

		assert.deepStrictEqual(released, [fast.path, slow.path]);
	});
});
