/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { INotebookEditorOptions } from '../../browser/notebookBrowser.js';
import { notebooksExtensionPoint } from '../../browser/notebookExtensionPoint.js';
import { NotebookProviderInfoStore } from '../../browser/services/notebookServiceImpl.js';
import { CellUri } from '../../common/notebookCommon.js';
import { INotebookEditorModelResolverService } from '../../common/notebookEditorModelResolverService.js';
import { NotebookProviderInfo } from '../../common/notebookProvider.js';
import { INotebookService } from '../../common/notebookService.js';
import { EditorResolverService } from '../../../../services/editor/browser/editorResolverService.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { EditorInputFactoryObject, IEditorResolverService, RegisteredEditorPriority } from '../../../../services/editor/common/editorResolverService.js';
import { IExtensionService, nullExtensionDescription } from '../../../../services/extensions/common/extensions.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';

suite('NotebookProviderInfoStore', function () {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite() as Pick<DisposableStore, 'add'>;

	test('Can\'t open untitled notebooks in test #119363', function () {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const store = new NotebookProviderInfoStore(
			new class extends mock<IStorageService>() {
				override get() { return ''; }
				override store() { }
				override getObject() { return {}; }
			},
			new class extends mock<IExtensionService>() {
				override onDidRegisterExtensions = Event.None;
			},
			disposables.add(instantiationService.createInstance(EditorResolverService)),
			new TestConfigurationService(),
			new class extends mock<IAccessibilityService>() {
				override onDidChangeScreenReaderOptimized: Event<void> = Event.None;
			},
			instantiationService,
			new class extends mock<IFileService>() {
				override hasProvider() { return true; }
			},
			new class extends mock<INotebookEditorModelResolverService>() { },
			new class extends mock<IUriIdentityService>() { }
		);
		disposables.add(store);

		const fooInfo = new NotebookProviderInfo({
			extension: nullExtensionDescription.identifier,
			id: 'foo',
			displayName: 'foo',
			selectors: [{ filenamePattern: '*.foo' }],
			priority: RegisteredEditorPriority.default,
			providerDisplayName: 'foo',
		});
		const barInfo = new NotebookProviderInfo({
			extension: nullExtensionDescription.identifier,
			id: 'bar',
			displayName: 'bar',
			selectors: [{ filenamePattern: '*.bar' }],
			priority: RegisteredEditorPriority.default,
			providerDisplayName: 'bar',
		});

		store.add(fooInfo);
		store.add(barInfo);

		assert.ok(store.get('foo'));
		assert.ok(store.get('bar'));
		assert.ok(!store.get('barfoo'));

		let providers = store.getContributedNotebook(URI.parse('file:///test/nb.foo'));
		assert.strictEqual(providers.length, 1);
		assert.strictEqual(providers[0] === fooInfo, true);

		providers = store.getContributedNotebook(URI.parse('file:///test/nb.bar'));
		assert.strictEqual(providers.length, 1);
		assert.strictEqual(providers[0] === barInfo, true);

		providers = store.getContributedNotebook(URI.parse('untitled:///Untitled-1'));
		assert.strictEqual(providers.length, 2);
		assert.strictEqual(providers[0] === fooInfo, true);
		assert.strictEqual(providers[1] === barInfo, true);

		providers = store.getContributedNotebook(URI.parse('untitled:///test/nb.bar'));
		assert.strictEqual(providers.length, 1);
		assert.strictEqual(providers[0] === barInfo, true);
	});

	test('opens a cell output without loading the notebook and reuses the editor of the group', async function () {
		const resource = URI.parse('file:///test/nb.foo');
		const resolve = sinon.stub();
		const factories: EditorInputFactoryObject[] = [];
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(INotebookService, { onDidAddNotebookDocument: Event.None });
		instantiationService.stub(INotebookEditorModelResolverService, { resolve });
		instantiationService.stub(IEditorResolverService, {
			bufferChangeEvents() { }, // don't load the notebook types of other tests
			registerEditor(...args: Parameters<IEditorResolverService['registerEditor']>) {
				factories.push(args[3]);
				return Disposable.None;
			}
		});
		// The handler of an extension point can only be set once
		const setHandler = sinon.stub(notebooksExtensionPoint, 'setHandler').returns(Disposable.None);
		disposables.add(toDisposable(() => setHandler.restore()));
		const store = disposables.add(instantiationService.createInstance(NotebookProviderInfoStore));
		store.add(new NotebookProviderInfo({
			extension: nullExtensionDescription.identifier,
			id: 'foo',
			displayName: 'foo',
			selectors: [{ filenamePattern: '*.foo' }],
			priority: RegisteredEditorPriority.default,
			providerDisplayName: 'foo',
		}));

		const cell = CellUri.generate(resource, 1);
		const output = CellUri.generateCellOutputUriWithIndex(resource, cell, 0);
		const open = async (uri: URI, editors: EditorInput[]) => factories[0].createEditorInput!({ resource: uri }, upcastPartial<IEditorGroup>({ editors }));
		const other = await open(URI.parse('file:///test/other.foo'), []);
		disposables.add(other.editor);
		const first = await open(output, [other.editor]);
		disposables.add(first.editor);
		const second = await open(output, [other.editor, first.editor]);
		// When several files are opened, the first one can replace the preview editor and dispose its input
		const file = await open(resource, [first.editor]);
		disposables.add(file.editor);

		assert.deepStrictEqual({
			notebook: first.editor.resource?.toString(),
			cell: (first.options as INotebookEditorOptions).cellOptions?.resource.toString(),
			isLoaded: resolve.called,
			isReused: second.editor === first.editor,
			isReusedForFile: file.editor === first.editor
		}, {
			notebook: resource.toString(),
			cell: cell.toString(),
			isLoaded: false,
			isReused: true,
			isReusedForFile: false
		});
	});
});
