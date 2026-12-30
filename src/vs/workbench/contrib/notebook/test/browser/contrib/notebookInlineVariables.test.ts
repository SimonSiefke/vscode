/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { mock } from '../../../../../../base/test/common/mock.js';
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
import { CodeCellViewModel } from '../../../browser/viewModel/codeCellViewModel.js';
import { NotebookViewModel } from '../../../browser/viewModel/notebookViewModelImpl.js';
import { CellEditType, CellKind, NotebookSetting } from '../../../common/notebookCommon.js';
import { ICellExecutionStateChangedEvent, IExecutionStateChangedEvent, INotebookExecutionStateService, NotebookExecutionType } from '../../../common/notebookExecutionStateService.js';
import { INotebookKernelService } from '../../../common/notebookKernelService.js';
import { setupInstantiationService, TestNotebookExecutionStateService, withTestNotebook } from '../testNotebookEditor.js';

suite('NotebookInlineVariablesController', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;
	let onDidChangeExecution: Emitter<ICellExecutionStateChangedEvent | IExecutionStateChangedEvent>;
	let values: DeferredPromise<InlineValue[]>;
	let token: CancellationToken | undefined;

	setup(() => {
		instantiationService = setupInstantiationService(disposables);
		const executionEmitter = onDidChangeExecution = disposables.add(new Emitter());
		instantiationService.stub(INotebookExecutionStateService, new class extends TestNotebookExecutionStateService {
			override onDidChangeExecution = executionEmitter.event;
		});
		instantiationService.stub(IDebugService, new class extends mock<IDebugService>() {
			override get state() { return State.Inactive; }
		});
		instantiationService.stub(INotebookKernelService, new class extends mock<INotebookKernelService>() {
			override getMatchingKernel() { return { selected: undefined, suggestions: [], all: [], hidden: [] }; }
		});
		(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(NotebookSetting.notebookInlineValues, 'auto');

		values = new DeferredPromise();
		token = undefined;
		const languageFeaturesService = new LanguageFeaturesService();
		disposables.add(languageFeaturesService.inlineValuesProvider.register('*', {
			provideInlineValues: (_model, _viewPort, _context, requestToken) => {
				token = requestToken;
				return values.p;
			}
		}));
		instantiationService.stub(ILanguageFeaturesService, languageFeaturesService);
	});

	/** Runs the only cell of a notebook and returns the ids of its decorations. */
	async function runCell(editor: IActiveNotebookEditorDelegate, viewModel: NotebookViewModel): Promise<ReadonlySet<string>> {
		disposables.add(instantiationService.createInstance(NotebookInlineVariablesController, editor));
		const cell = viewModel.viewCells[0] as CodeCellViewModel;
		cell.model.textModel = disposables.add(createTextModel('x = 1'));
		cell.resolveTextModel = async () => cell.model.textModel!;

		const decorations = new Set<string>();
		const deltaModelDecorations = cell.deltaModelDecorations.bind(cell);
		cell.deltaModelDecorations = (oldDecorations, newDecorations) => {
			oldDecorations.forEach(id => decorations.delete(id));
			const ids = deltaModelDecorations(oldDecorations, newDecorations);
			ids.forEach(id => decorations.add(id));
			return ids;
		};

		onDidChangeExecution.fire({
			type: NotebookExecutionType.cell,
			cellHandle: cell.handle,
			notebook: editor.textModel.uri,
			affectsNotebook: () => true,
			affectsCell: () => true,
			changed: undefined
		});
		await timeout(0);
		return decorations;
	}

	function deleteCell(editor: IActiveNotebookEditorDelegate): void {
		editor.textModel.applyEdits([{ editType: CellEditType.Replace, index: 0, count: 1, cells: [] }], true, undefined, () => undefined, undefined, true);
	}

	async function resolveValues(): Promise<void> {
		values.complete([{ type: 'text', range: new Range(1, 1, 1, 6), text: 'value' }]);
		await timeout(0);
	}

	test('the inline values of a deleted cell are removed', async () => {
		await withTestNotebook([['x = 1', 'python', CellKind.Code, [], {}]], async (editor, viewModel) => {
			const decorations = await runCell(editor, viewModel);
			await resolveValues();
			const before = { hasDecorations: decorations.size > 0, isCancelled: token?.isCancellationRequested };
			deleteCell(editor);

			assert.deepStrictEqual(
				{ before, after: { hasDecorations: decorations.size > 0, isCancelled: token?.isCancellationRequested } },
				{ before: { hasDecorations: true, isCancelled: false }, after: { hasDecorations: false, isCancelled: true } }
			);
		}, instantiationService);
	});

	test('inline values that arrive after the cell was deleted are ignored', async () => {
		await withTestNotebook([['x = 1', 'python', CellKind.Code, [], {}]], async (editor, viewModel) => {
			const decorations = await runCell(editor, viewModel);
			const wasRequested = !!token;
			deleteCell(editor);
			await resolveValues();

			assert.deepStrictEqual({ wasRequested, decorations: [...decorations] }, { wasRequested: true, decorations: [] });
		}, instantiationService);
	});
});
