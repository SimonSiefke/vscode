/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as DOM from '../../../../../base/browser/dom.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Mimes } from '../../../../../base/common/mime.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IUndoRedoService, UndoRedoElementType } from '../../../../../platform/undoRedo/common/undoRedo.js';
import { TestEditorGroupView } from '../../../../test/browser/workbenchTestServices.js';
import { ICommonCellInfo } from '../../browser/notebookBrowser.js';
import { NotebookOutputEditor } from '../../browser/outputEditor/notebookOutputEditor.js';
import { NotebookOutputEditorInput } from '../../browser/outputEditor/notebookOutputEditorInput.js';
import { BackLayerWebView } from '../../browser/view/renderers/backLayerWebView.js';
import { NotebookCellTextModel } from '../../common/model/notebookCellTextModel.js';
import { CellKind, INotebookRendererInfo, IResolvedNotebookEditorModel } from '../../common/notebookCommon.js';
import { ICellExecutionStateChangedEvent, IExecutionStateChangedEvent, INotebookExecutionStateService } from '../../common/notebookExecutionStateService.js';
import { INotebookService } from '../../common/notebookService.js';
import { withTestNotebook } from './testNotebookEditor.js';

type ResolvedInput = NonNullable<Awaited<ReturnType<NotebookOutputEditorInput['resolve']>>>;

suite('NotebookOutputEditor', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('releases the preview of an input and keeps the undo history of the notebook', async () => {
		await withTestNotebook([
			['a', 'python', CellKind.Code, [{ outputId: 'a', outputs: [{ mime: Mimes.text, data: VSBuffer.fromString('a') }] }]],
			['b', 'python', CellKind.Code, [{ outputId: 'b', outputs: [{ mime: Mimes.text, data: VSBuffer.fromString('b') }] }]],
		], async (_editor, viewModel, disposables, instantiationService) => {
			instantiationService.stub(INotebookService, new class extends mock<INotebookService>() {
				override getOutputMimeTypeInfo() { return [{ mimeType: Mimes.text, rendererId: 'renderer', isTrusted: true }]; }
				override getRendererInfo() { return upcastPartial<INotebookRendererInfo>({ id: 'renderer' }); }
			});
			await (instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration('editor', { fontFamily: 'monospace', fontSize: 14 });
			// The view model of the preview listens to this event until it is disposed.
			const onDidChangeExecution = disposables.add(new Emitter<ICellExecutionStateChangedEvent | IExecutionStateChangedEvent>());
			instantiationService.stub(INotebookExecutionStateService, 'onDidChangeExecution', onDidChangeExecution.event);
			const notebook = viewModel.notebookDocument;
			const undoRedoService = instantiationService.get(IUndoRedoService);
			for (const { uri } of notebook.cells) {
				undoRedoService.pushElement({ type: UndoRedoElementType.Resource, resource: uri, label: 'edit', code: 'edit', undo: () => { }, redo: () => { } });
			}

			const container = DOM.append(DOM.getActiveDocument().body, DOM.$('div'));
			disposables.add({ dispose: () => container.remove() });
			const editor = disposables.add(instantiationService.createInstance(NotebookOutputEditor, new TestEditorGroupView(0)));
			editor.create(container);

			const createInput = (cell: NotebookCellTextModel | undefined, ready = Promise.resolve()) => {
				const model = cell ? upcastPartial<ResolvedInput>({ resolvedNotebookEditorModel: upcastPartial<IResolvedNotebookEditorModel>({ viewType: notebook.viewType, notebook }), notebookUri: notebook.uri, cell, outputId: cell.outputs[0].outputId }) : null;
				return new class extends mock<NotebookOutputEditorInput>() {
					override async resolve() {
						await ready;
						return model;
					}
				};
			};
			const webviews: { outputs: string[]; disposed: number }[] = [];
			const show = async (cell: NotebookCellTextModel) => {
				const webview = { outputs: [] as string[], disposed: 0 };
				webviews.push(webview);
				instantiationService.stubInstance<BackLayerWebView<ICommonCellInfo>>(BackLayerWebView, {
					element: DOM.$('.webview'),
					createWebview: async () => { },
					createOutput: (_cellInfo, content) => { webview.outputs.push(content.source.model.outputId); },
					dispose: () => { webview.disposed++; }
				});
				await editor.setInput(createInput(cell), undefined, {}, CancellationToken.None);
			};
			const snapshot = () => ({
				webviews: webviews.map(({ outputs, disposed }) => ({ outputs: [...outputs], disposed })),
				elements: container.querySelectorAll('.webview').length,
				viewModel: onDidChangeExecution.hasListeners(),
				canUndo: notebook.cells.map(cell => undoRedoService.canUndo(cell.uri)),
			});

			await show(notebook.cells[0]);
			const shown = snapshot();
			editor.clearInput();
			const cleared = snapshot();

			// Inputs that are still resolving when they are closed or replaced must not touch the next preview.
			const ready = new DeferredPromise<void>();
			const cancellation = disposables.add(new CancellationTokenSource());
			const pending = [undefined, notebook.cells[0]].map(cell => editor.setInput(createInput(cell, ready.p), undefined, {}, cancellation.token));
			cancellation.cancel();
			editor.clearInput();
			await show(notebook.cells[1]);
			await ready.complete();
			await Promise.all(pending);
			const shownAgain = snapshot();
			editor.dispose();
			const disposed = snapshot();

			assert.deepStrictEqual({ shown, cleared, shownAgain, disposed }, {
				shown: { webviews: [{ outputs: ['a'], disposed: 0 }], elements: 1, viewModel: true, canUndo: [true, true] },
				cleared: { webviews: [{ outputs: ['a'], disposed: 1 }], elements: 0, viewModel: false, canUndo: [true, true] },
				shownAgain: { webviews: [{ outputs: ['a'], disposed: 1 }, { outputs: ['b'], disposed: 0 }], elements: 1, viewModel: true, canUndo: [true, true] },
				disposed: { webviews: [{ outputs: ['a'], disposed: 1 }, { outputs: ['b'], disposed: 1 }], elements: 0, viewModel: false, canUndo: [true, true] },
			});
		});
	});
});
