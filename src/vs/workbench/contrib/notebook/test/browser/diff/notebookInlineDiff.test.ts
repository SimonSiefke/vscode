/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICodeEditor } from '../../../../../../editor/browser/editorBrowser.js';
import { NotebookInlineDiffDecorationContribution } from '../../../browser/diff/inlineDiff/notebookInlineDiff.js';
import { IActiveNotebookEditor, ICellViewModel, INotebookEditor, INotebookViewModel } from '../../../browser/notebookBrowser.js';
import { NotebookOptions } from '../../../browser/notebookOptions.js';
import { NotebookTextModel } from '../../../common/model/notebookTextModel.js';
import { CellKind } from '../../../common/notebookCommon.js';
import { ICellRange } from '../../../common/notebookRange.js';
import { INotebookEditorWorkerService } from '../../../common/services/notebookWorkerService.js';
import { withTestNotebookDiffModel } from '../testNotebookEditor.js';

suite('NotebookInlineDiffDecorationContribution', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('showing the inline diff again releases the previous decorators and listeners', async () => {
		await withTestNotebookDiffModel([
			['original', 'javascript', CellKind.Code, [], {}]
		], [
			['modified', 'javascript', CellKind.Code, [], {}]
		], async ({ original, modified }, disposables, accessor) => {
			let cellEditorListeners = 0;
			const onDidDisposeCellEditor = disposables.add(new Emitter<void>({ onDidAddListener: () => cellEditorListeners++, onWillRemoveListener: () => cellEditorListeners-- }));
			const cell = upcastPartial<ICellViewModel>({ handle: modified.notebook.cells[0].handle });
			const cellEditor = upcastPartial<ICodeEditor>({ onDidDispose: onDidDisposeCellEditor.event });
			const previousModelToCompare = observableValue<NotebookTextModel | undefined>('previousModelToCompare', undefined);
			const notebookEditor = new class extends mock<INotebookEditor>() {
				override readonly notebookOptions = upcastPartial<NotebookOptions>({ previousModelToCompare });
				override readonly textModel = modified.notebook;
				override readonly codeEditors: [ICellViewModel, ICodeEditor][] = [[cell, cellEditor]];
				override readonly visibleRanges: ICellRange[] = [];
				override readonly onDidChangeVisibleRanges = Event.None;
				override readonly onDidChangeModel = Event.None;
				override hasModel(): this is IActiveNotebookEditor { return true; }
				override getViewModel() { return upcastPartial<INotebookViewModel>({ notebookDocument: modified.notebook }); }
				override deltaCellDecorations() { return []; }
			};
			accessor.stub(INotebookEditorWorkerService, {
				computeDiff: async () => ({
					cellsDiff: { changes: [{ originalStart: 0, originalLength: 1, modifiedStart: 0, modifiedLength: 1 }], quitEarly: false },
					metadataChanged: false
				})
			});
			const contribution = disposables.add(accessor.createInstance(NotebookInlineDiffDecorationContribution, notebookEditor));
			const owned = (contribution as unknown as { _store: { _toDispose: Set<object> } })._store._toDispose;
			const showInlineDiff = async () => {
				previousModelToCompare.set(undefined, undefined);
				previousModelToCompare.set(original.notebook, undefined);
				await timeout(0); // the stubbed diff resolves in microtasks
				return { cellEditorListeners, owned: owned.size };
			};

			const first = await showInlineDiff();
			const second = await showInlineDiff();

			assert.deepStrictEqual({ decorated: first.cellEditorListeners, second }, { decorated: 1, second: first });
		});
	});
});
