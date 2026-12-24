/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as DOM from '../../../../../base/browser/dom.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FoldingController } from '../../browser/controller/foldingController.js';
import { INotebookEditorContribution } from '../../browser/notebookBrowser.js';
import { FoldedCellHint } from '../../browser/view/cellParts/foldedCellHint.js';
import { FoldingModel, updateFoldingStateAtIndex } from '../../browser/viewModel/foldingModel.js';
import { MarkupCellViewModel } from '../../browser/viewModel/markupCellViewModel.js';
import { CellKind } from '../../common/notebookCommon.js';
import { INotebookExecutionStateService } from '../../common/notebookExecutionStateService.js';
import { withTestNotebook } from './testNotebookEditor.js';

suite('FoldedCellHint', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('only the current expand button has a click listener', async () => {
		await withTestNotebook([
			['# header 1', 'markdown', CellKind.Markup, [], {}],
			['body', 'markdown', CellKind.Markup, [], {}],
			['# header 2', 'markdown', CellKind.Markup, [], {}],
			['body', 'markdown', CellKind.Markup, [], {}],
		], (editor, viewModel, ds, accessor) => {
			const foldingModel = ds.add(new FoldingModel());
			foldingModel.attachViewModel(viewModel);
			updateFoldingStateAtIndex(foldingModel, 0, true);
			updateFoldingStateAtIndex(foldingModel, 2, true);
			viewModel.updateFoldingRanges(foldingModel.regions);

			const expanded: number[] = [];
			const controller = new class extends mock<FoldingController>() {
				override setFoldingStateDown(index: number) { expanded.push(index); }
			};
			editor.getContribution = <T extends INotebookEditorContribution>() => controller as INotebookEditorContribution as T;
			const container = DOM.$('.notebook-folded-hint');
			const hint = ds.add(new FoldedCellHint(editor, container, accessor.get(INotebookExecutionStateService)));
			const button = () => container.querySelector<HTMLElement>('.cell-expand-part-button')!;
			const first = viewModel.cellAt(0) as MarkupCellViewModel;
			const second = viewModel.cellAt(2) as MarkupCellViewModel;

			hint.didRenderCell(first);
			const replacedByLayout = button();
			hint.updateInternalLayoutNow(first);
			const replacedByOtherCell = button();
			hint.didRenderCell(second);
			const current = button();
			for (const element of [replacedByLayout, replacedByOtherCell, current]) {
				element.dispatchEvent(new MouseEvent('click'));
			}
			hint.dispose();
			current.dispatchEvent(new MouseEvent('click'));

			assert.deepStrictEqual(expanded, [2]);
		});
	});
});
