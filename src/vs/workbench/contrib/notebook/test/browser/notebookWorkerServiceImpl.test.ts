/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IWebWorkerClient, Proxied } from '../../../../../base/common/worker/webWorker.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { IWebWorkerService } from '../../../../../platform/webWorker/browser/webWorkerService.js';
import { NotebookEditorWorkerServiceImpl } from '../../browser/services/notebookWorkerServiceImpl.js';
import { CellEditType, CellKind } from '../../common/notebookCommon.js';
import { INotebookService } from '../../common/notebookService.js';
import { NotebookWorker } from '../../common/services/notebookWebWorker.js';
import { withTestNotebook } from './testNotebookEditor.js';

suite('NotebookEditorWorkerService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('sends each change of a cell once after the cell was removed and inserted again', async () => {
		await withTestNotebook([['a', 'javascript', CellKind.Code, [], {}], ['b', 'javascript', CellKind.Code, [], {}]], async (editor, viewModel, _disposables, accessor) => {
			const notebook = editor.textModel;
			const [cell, otherCell] = notebook.cells;
			const textModels = [cell, otherCell].map(cell => cell.textModel = store.add(createTextModel('')));
			const changedCells: number[] = [];
			const changeCells = (text: string) => {
				textModels.forEach(textModel => textModel.setValue(text));
				return changedCells.splice(0);
			};
			const worker = new class extends NotebookWorker {
				override $acceptCellModelChanged(_url: string, handle: number) { changedCells.push(handle); }
			}();
			const service = store.add(new NotebookEditorWorkerServiceImpl(
				new class extends mock<INotebookService>() {
					override listNotebookDocuments() { return [notebook]; }
				}(),
				accessor.get(IModelService),
				new class extends mock<IWebWorkerService>() {
					override createWorkerClient<T extends object>(): IWebWorkerClient<T> {
						return upcastPartial<IWebWorkerClient<T>>({ proxy: worker as unknown as Proxied<T>, dispose() { } });
					}
				}(),
			));
			await service.canPromptRecommendation(notebook.uri);

			notebook.applyEdits([{ editType: CellEditType.Replace, index: 0, count: 1, cells: [] }], true, undefined, () => undefined, undefined, true);
			const removed = changeCells('a');
			await viewModel.undo();
			const inserted = changeCells('b');

			assert.deepStrictEqual({ removed, inserted }, { removed: [otherCell.handle], inserted: [cell.handle, otherCell.handle] });
		});
	});
});
