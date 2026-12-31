/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { createModelServices } from '../../../../../editor/test/common/testTextModel.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { CellInfoContentProvider, NotebookMetadataContentProvider } from '../../browser/notebookContentProviders.js';
import { NotebookCellTextModel } from '../../common/model/notebookCellTextModel.js';
import { NotebookTextModel } from '../../common/model/notebookTextModel.js';
import { CellUri, IResolvedNotebookEditorModel, NotebookMetadataUri } from '../../common/notebookCommon.js';
import { INotebookEditorModelResolverService } from '../../common/notebookEditorModelResolverService.js';

suite('Notebook metadata content providers', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('release their notebook listener only with the metadata text model', async () => {
		const released: string[] = [];
		const notebook = upcastPartial<NotebookTextModel>({
			cells: [upcastPartial<NotebookCellTextModel>({ handle: 0, metadata: {}, language: 'python' })],
			metadata: {},
			transientOptions: { transientOutputs: false, transientCellMetadata: {}, transientDocumentMetadata: {}, cellContentMetadata: {} },
			// Records every dispose call, also a second one
			onDidChangeContent: () => ({ dispose: () => released.push('listener') })
		});
		const instantiationService = createModelServices(store.add(new DisposableStore()), [
			[ITextModelService, upcastPartial<ITextModelService>({ registerTextModelContentProvider: () => Disposable.None })],
			[ILabelService, upcastPartial<ILabelService>({ registerFormatter: () => Disposable.None })],
			[INotebookEditorModelResolverService, upcastPartial<INotebookEditorModelResolverService>({
				resolve: async () => ({ object: upcastPartial<IResolvedNotebookEditorModel>({ notebook }), dispose: () => released.push('notebook reference') })
			})],
		]);
		const notebookUri = URI.file('/test.ipynb');

		const cellProvider = instantiationService.createInstance(CellInfoContentProvider);
		const cellMetadata = await cellProvider.provideMetadataTextContent(CellUri.generateCellPropertyUri(notebookUri, 0, Schemas.vscodeNotebookCellMetadata));
		cellMetadata!.dispose();
		cellProvider.dispose();

		const notebookProvider = instantiationService.createInstance(NotebookMetadataContentProvider);
		const notebookMetadata = await notebookProvider.provideMetadataTextContent(NotebookMetadataUri.generate(notebookUri));
		notebookMetadata!.dispose();
		notebookProvider.dispose();

		assert.deepStrictEqual(released, ['listener', 'notebook reference', 'listener', 'notebook reference']);
	});
});
