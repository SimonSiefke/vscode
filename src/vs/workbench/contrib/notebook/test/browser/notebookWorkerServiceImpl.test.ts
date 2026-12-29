/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IWebWorkerClient, Proxied } from '../../../../../base/common/worker/webWorker.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { IWebWorkerService } from '../../../../../platform/webWorker/browser/webWorkerService.js';
import { NotebookEditorWorkerServiceImpl } from '../../browser/services/notebookWorkerServiceImpl.js';
import { CellEditType, CellKind } from '../../common/notebookCommon.js';
import { INotebookService } from '../../common/notebookService.js';
import { withTestNotebook } from './testNotebookEditor.js';

suite('NotebookEditorWorkerService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('sends each change of a cell once after the cell was removed and inserted again', async () => {
		await withTestNotebook([['a', 'javascript', CellKind.Code, [], {}]], async (editor, viewModel, _disposables, accessor) => {
			const notebook = editor.textModel;
			const changedCells: number[] = [];
			const proxy = new class extends mock<Proxied<object>>() {
				$acceptNewModel() { return Promise.resolve(); }
				$acceptModelChanged() { return Promise.resolve(); }
				$acceptRemovedModel() { return Promise.resolve(); }
				$acceptCellModelChanged(_url: string, handle: number) { changedCells.push(handle); return Promise.resolve(); }
				$canPromptRecommendation() { return Promise.resolve(false); }
			}();
			const service = store.add(new NotebookEditorWorkerServiceImpl(
				new class extends mock<INotebookService>() {
					override listNotebookDocuments() { return [notebook]; }
				}(),
				accessor.get(IModelService),
				new class extends mock<IWebWorkerService>() {
					override createWorkerClient<T extends object>(): IWebWorkerClient<T> {
						return new class extends mock<IWebWorkerClient<T>>() {
							override proxy = proxy as Proxied<T>;
							override dispose(): void { }
						}();
					}
				}(),
			));
			await service.canPromptRecommendation(notebook.uri);

			notebook.applyEdits([{ editType: CellEditType.Replace, index: 1, count: 0, cells: [{ source: 'b', language: 'javascript', cellKind: CellKind.Code, outputs: [], mime: undefined }] }], true, undefined, () => undefined, undefined, true);
			const cell = notebook.cells[1];
			const textModel = store.add(createTextModel('b'));
			cell.textModel = textModel;
			for (let i = 0; i < 3; i++) {
				await viewModel.undo();
				await viewModel.redo();
			}
			assert.strictEqual(notebook.cells[1], cell);
			textModel.setValue('c');
			const inserted = changedCells.splice(0);
			await viewModel.undo();
			textModel.setValue('d');
			const removed = changedCells.splice(0);

			assert.deepStrictEqual({ inserted, removed }, { inserted: [cell.handle], removed: [] });
		});
	});
});
