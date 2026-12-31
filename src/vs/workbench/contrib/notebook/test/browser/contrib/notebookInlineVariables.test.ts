/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { InlineValue } from '../../../../../../editor/common/languages.js';
import { ILanguageFeaturesService } from '../../../../../../editor/common/services/languageFeatures.js';
import { LanguageFeaturesService } from '../../../../../../editor/common/services/languageFeaturesService.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IDebugService, State } from '../../../../debug/common/debug.js';
import { NotebookInlineVariablesController } from '../../../browser/contrib/notebookVariables/notebookInlineVariables.js';
import { IActiveNotebookEditorDelegate } from '../../../browser/notebookBrowser.js';
import { CellEditType, CellKind, NotebookSetting } from '../../../common/notebookCommon.js';
import { ICellExecutionStateChangedEvent, INotebookExecutionStateService, NotebookExecutionType } from '../../../common/notebookExecutionStateService.js';
import { INotebookKernelService } from '../../../common/notebookKernelService.js';
import { MockNotebookCell, setupInstantiationService, withTestNotebook } from '../testNotebookEditor.js';

suite('NotebookInlineVariablesController', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const cells: MockNotebookCell[] = [['x = 1', 'python', CellKind.Code]];

	let instantiationService: TestInstantiationService;
	let onDidChangeExecution: Emitter<ICellExecutionStateChangedEvent>;
	let values: DeferredPromise<InlineValue[]>;

	setup(() => {
		instantiationService = setupInstantiationService(disposables);
		onDidChangeExecution = disposables.add(new Emitter());
		instantiationService.stub(INotebookExecutionStateService, 'onDidChangeExecution', onDidChangeExecution.event);
		instantiationService.stub(IDebugService, { state: State.Inactive });
		instantiationService.stub(INotebookKernelService, { getMatchingKernel: () => ({ selected: undefined, suggestions: [], all: [], hidden: [] }) });
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [NotebookSetting.notebookInlineValues]: 'auto' }));

		values = new DeferredPromise();
		const languageFeaturesService = new LanguageFeaturesService();
		disposables.add(languageFeaturesService.inlineValuesProvider.register('*', {
			provideInlineValues: () => values.p
		}));
		instantiationService.stub(ILanguageFeaturesService, languageFeaturesService);
	});

	/** Creates the controller and returns a function that lists, for each change of the decorations of the only cell, whether values were added. */
	function setupCell(editor: IActiveNotebookEditorDelegate): () => boolean[] {
		disposables.add(instantiationService.createInstance(NotebookInlineVariablesController, editor));
		const cell = editor.cellAt(0);
		const model = cell.model.textModel = disposables.add(createTextModel('x = 1'));
		cell.resolveTextModel = async () => model;
		const setDecorations = sinon.spy(cell, 'deltaModelDecorations');
		return () => setDecorations.args.map(([, added]) => added.length > 0);
	}

	async function runCell(editor: IActiveNotebookEditorDelegate, notebook = editor.textModel.uri): Promise<void> {
		onDidChangeExecution.fire({
			type: NotebookExecutionType.cell,
			cellHandle: editor.cellAt(0).handle,
			notebook,
			affectsNotebook: () => true,
			affectsCell: () => true
		});
		await timeout(0);
	}

	function deleteCell(editor: IActiveNotebookEditorDelegate): void {
		editor.textModel.applyEdits([{ editType: CellEditType.Replace, index: 0, count: 1, cells: [] }], true, undefined, () => undefined, undefined, true);
	}

	async function resolveValues(): Promise<void> {
		values.complete([{ type: 'text', range: new Range(1, 1, 1, 6), text: 'value' }]);
		await timeout(0);
	}

	test('the inline values of a deleted cell are removed', async () => {
		await withTestNotebook(cells, async editor => {
			const getChanges = setupCell(editor);
			await runCell(editor);
			await resolveValues();
			deleteCell(editor);

			// every run first clears the old values
			assert.deepStrictEqual(getChanges(), [false, true, false]);
		}, instantiationService);
	});

	test('inline values that arrive after the cell was deleted are ignored', async () => {
		await withTestNotebook(cells, async editor => {
			const getChanges = setupCell(editor);
			await runCell(editor);
			deleteCell(editor);
			await resolveValues();

			assert.deepStrictEqual(getChanges(), [false]);
		}, instantiationService);
	});

	test('inline values of an older run are ignored', async () => {
		await withTestNotebook(cells, async editor => {
			const getChanges = setupCell(editor);
			await runCell(editor);
			await runCell(editor);
			await resolveValues();

			assert.deepStrictEqual(getChanges(), [false, false, true]);
		}, instantiationService);
	});

	test('running a cell in another notebook does not cancel the request', async () => {
		await withTestNotebook(cells, async editor => {
			const getChanges = setupCell(editor);
			await runCell(editor);
			// cells of different notebooks can have the same handle
			await runCell(editor, URI.parse('test:/other.ipynb'));
			await resolveValues();

			assert.deepStrictEqual(getChanges(), [false, true]);
		}, instantiationService);
	});
});
