/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { $, append } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEditorProgressService } from '../../../../../platform/progress/common/progress.js';
import { IUserInteractionService, MockUserInteractionService } from '../../../../../platform/userInteraction/browser/userInteractionService.js';
import { ISearchService, ITextQuery, TextSearchMatch } from '../../../../services/search/common/search.js';
import { TestEditorGroupView, TestServiceAccessor, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { INotebookEditorService } from '../../../notebook/browser/services/notebookEditorService.js';
import { IReplaceService } from '../../../search/browser/replace.js';
import { INotebookSearchService } from '../../../search/common/notebookSearch.js';
import { SearchEditor } from '../../browser/searchEditor.js';
import { getOrMakeSearchEditorInput } from '../../browser/searchEditorInput.js';
import { SearchEditorModel, searchEditorModelFactory } from '../../browser/searchEditorModel.js';
import '../../browser/media/searchEditor.css';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { newWriteableStream } from '../../../../../base/common/stream.js';
import { UntitledTextEditorService } from '../../../../services/untitled/common/untitledTextEditorService.js';
import { defaultSearchConfig, serializeSearchConfiguration } from '../../browser/searchEditorSerialization.js';

suite('SearchEditorModel', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const resource = URI.from({ scheme: 'search-editor', fragment: 'test' });

	teardown(() => searchEditorModelFactory.models.delete(resource));

	function createServices() {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const accessor = instantiationService.createInstance(TestServiceAccessor);
		disposables.add(accessor.untitledTextEditorService as UntitledTextEditorService);
		disposables.add(toDisposable(() => accessor.modelService.destroyModel(resource)));
		return { instantiationService, accessor };
	}

	for (const source of ['raw contents', 'existing model', 'existing file']) {
		test(`disposing while resolving ${source} does not create a text model`, async () => {
			const { instantiationService, accessor } = createServices();
			instantiationService.invokeFunction(services => {
				if (source === 'raw contents') {
					searchEditorModelFactory.initializeModelFromRawData(services, resource, defaultSearchConfig(), 'Discarded search contents');
				} else if (source === 'existing model') {
					searchEditorModelFactory.initializeModelFromExistingModel(services, resource, defaultSearchConfig());
				} else {
					searchEditorModelFactory.initializeModelFromExistingFile(services, resource, URI.file('/discarded.code-search'));
				}
			});
			const model = disposables.add(new SearchEditorModel(resource));
			const resolving = model.resolve();
			model.dispose();

			await assert.rejects(resolving, isCancellationError);
			assert.strictEqual(accessor.modelService.getModel(resource), null);
		});
	}

	test('disposed models do not resolve', async () => {
		const { instantiationService, accessor } = createServices();
		instantiationService.invokeFunction(services => searchEditorModelFactory.initializeModelFromRawData(services, resource, defaultSearchConfig(), 'Discarded search contents'));
		const model = disposables.add(new SearchEditorModel(resource));
		model.dispose();

		await assert.rejects(model.resolve(), isCancellationError);
		assert.strictEqual(accessor.modelService.getModel(resource), null);
	});

	test('disposing while reading a backup does not create a text model', async () => {
		const { instantiationService, accessor } = createServices();
		const reading = new DeferredPromise<void>();
		const stream = newWriteableStream<VSBuffer>(chunks => {
			void reading.complete();
			return VSBuffer.concat(chunks);
		});
		disposables.add(toDisposable(() => stream.destroy()));
		stream.write(VSBuffer.fromString(serializeSearchConfiguration(defaultSearchConfig()) + '\nDiscarded backup contents'));
		const stub = sinon.stub(accessor.workingCopyBackupService, 'resolve').resolves({ value: stream });
		disposables.add(toDisposable(() => stub.restore()));
		instantiationService.invokeFunction(services => searchEditorModelFactory.initializeModelFromRawData(services, resource, defaultSearchConfig(), undefined));
		const model = disposables.add(new SearchEditorModel(resource));
		const resolving = model.resolve();
		const canceled = assert.rejects(resolving, isCancellationError);
		await reading.p;
		model.dispose();
		stream.end();

		await canceled;
		assert.strictEqual(accessor.modelService.getModel(resource), null);
	});

	test('disposing after a saved file read starts does not create a text model', async () => {
		const { instantiationService, accessor } = createServices();
		const file = URI.file('/pending.code-search');
		const entered = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		const contents = serializeSearchConfiguration(defaultSearchConfig()) + '\nDiscarded saved contents';
		const read = sinon.stub(accessor.textFileService, 'read').callsFake(async () => {
			void entered.complete();
			await release.p;
			return { resource: file, name: 'pending.code-search', value: contents, encoding: 'utf8', size: contents.length, mtime: 0, ctime: 0, etag: '', readonly: false, locked: false, executable: false };
		});
		disposables.add(toDisposable(() => read.restore()));
		instantiationService.invokeFunction(services => searchEditorModelFactory.initializeModelFromExistingFile(services, resource, file));
		const model = disposables.add(new SearchEditorModel(resource));
		const canceled = assert.rejects(model.resolve(), isCancellationError);
		await entered.p;
		model.dispose();
		await release.complete();
		await canceled;
		assert.deepStrictEqual({ reads: read.callCount, model: accessor.modelService.getModel(resource) }, { reads: 1, model: null });
	});

	test('disposing synchronously when the existing model is removed prevents recreation', async () => {
		const { instantiationService, accessor } = createServices();
		const existing = disposables.add(accessor.modelService.createModel(serializeSearchConfiguration(defaultSearchConfig()) + '\nExisting saved contents', null, resource));
		instantiationService.invokeFunction(services => searchEditorModelFactory.initializeModelFromExistingModel(services, resource, defaultSearchConfig()));
		const model = disposables.add(new SearchEditorModel(resource));
		let removed = false;
		disposables.add(accessor.modelService.onModelRemoved(value => {
			if (value === existing) {
				removed = true;
				model.dispose();
			}
		}));
		await assert.rejects(model.resolve(), isCancellationError);
		assert.deepStrictEqual({ removed, disposed: existing.isDisposed(), model: accessor.modelService.getModel(resource) }, { removed: true, disposed: true, model: null });
	});

	test('an obsolete backup stream preserves a fully resolved replacement', async () => {
		const { instantiationService, accessor } = createServices();
		const reading = new DeferredPromise<void>();
		const stream = newWriteableStream<VSBuffer>(chunks => {
			void reading.complete();
			return VSBuffer.concat(chunks);
		});
		disposables.add(toDisposable(() => stream.destroy()));
		stream.write(VSBuffer.fromString(serializeSearchConfiguration(defaultSearchConfig()) + '\nDiscarded backup contents'));
		const resolve = sinon.stub(accessor.workingCopyBackupService, 'resolve');
		resolve.onFirstCall().resolves({ value: stream });
		resolve.onSecondCall().resolves(undefined);
		disposables.add(toDisposable(() => resolve.restore()));
		instantiationService.invokeFunction(services => searchEditorModelFactory.initializeModelFromRawData(services, resource, defaultSearchConfig(), undefined));
		const old = disposables.add(new SearchEditorModel(resource));
		const canceled = assert.rejects(old.resolve(), isCancellationError);
		await reading.p;
		old.dispose();
		instantiationService.invokeFunction(services => searchEditorModelFactory.initializeModelFromRawData(services, resource, defaultSearchConfig(), 'Replacement contents'));
		const replacement = disposables.add(new SearchEditorModel(resource));
		const { resultsModel } = await replacement.resolve();
		stream.end();
		await canceled;
		assert.deepStrictEqual({ current: accessor.modelService.getModel(resource) === resultsModel, disposed: resultsModel.isDisposed(), contents: resultsModel.getValue() }, { current: true, disposed: false, contents: 'Replacement contents' });
	});

	test('an obsolete resolution preserves the replacement model', async () => {
		const { instantiationService, accessor } = createServices();
		instantiationService.invokeFunction(services => searchEditorModelFactory.initializeModelFromRawData(services, resource, defaultSearchConfig(), 'Discarded contents'));
		const model = disposables.add(new SearchEditorModel(resource));
		const canceled = assert.rejects(model.resolve(), isCancellationError);
		model.dispose();
		instantiationService.invokeFunction(services => searchEditorModelFactory.initializeModelFromRawData(services, resource, defaultSearchConfig(), 'Replacement contents'));
		const replacement = disposables.add(new SearchEditorModel(resource));
		const data = await replacement.resolve();
		await canceled;

		assert.deepStrictEqual({
			current: accessor.modelService.getModel(resource) === data.resultsModel,
			contents: data.resultsModel.getValue()
		}, { current: true, contents: 'Replacement contents' });
	});

	test('concurrent resolutions share the live text model and configuration', async () => {
		const { instantiationService } = createServices();
		instantiationService.invokeFunction(services => searchEditorModelFactory.initializeModelFromRawData(services, resource, { ...defaultSearchConfig(), query: 'query' }, 'Search contents'));
		const model = disposables.add(new SearchEditorModel(resource));
		const [first, second] = await Promise.all([model.resolve(), model.resolve()]);

		assert.deepStrictEqual({
			same: first === second,
			contents: first.resultsModel.getValue(),
			query: first.configurationModel.config.query
		}, { same: true, contents: 'Search contents', query: 'query' });
	});

	test('restores a hidden search after another search finishes in the same pane', async () => {
		const configurationService = new TestConfigurationService({
			editor: {},
			search: { searchOnType: false, searchEditor: { defaultNumberOfContextLines: 0 } },
		});
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const services = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		services.stub(IUserInteractionService, new MockUserInteractionService());
		services.stub(IMenuService, disposables.add(services.createInstance(MenuService)));
		services.stub(IReplaceService, new class extends mock<IReplaceService>() { }());
		services.stub(IEditorProgressService, new class extends mock<IEditorProgressService>() {
			override async showWhile(promise: Promise<unknown>) { await promise; }
		}());
		services.stub(INotebookEditorService, new class extends mock<INotebookEditorService>() {
			override onDidAddNotebookEditor = Event.None;
			override retrieveExistingWidgetFromURI() { return undefined; }
		}());
		const empty = { results: [], messages: [] };
		services.stub(INotebookSearchService, new class extends mock<INotebookSearchService>() {
			override notebookSearch() {
				return { openFilesToScan: new ResourceSet(), allScannedFiles: Promise.resolve(new ResourceSet()), completeData: Promise.resolve(empty) };
			}
		}());
		const started = new DeferredPromise<void>();
		const finish = new DeferredPromise<void>();
		services.stub(ISearchService, new class extends mock<ISearchService>() {
			override textSearchSplitSyncAsync(query: ITextQuery) {
				const text = query.contentPattern.pattern;
				const match = new TextSearchMatch(text, { startLineNumber: 0, startColumn: 0, endLineNumber: 0, endColumn: text.length });
				const results = [{ resource: URI.file('/matches.txt'), results: [match] }];
				if (text === 'river') { started.complete(); }
				return { syncResults: { results, messages: [] }, asyncResults: text === 'river' ? finish.p.then(() => empty) : Promise.resolve(empty) };
			}
		}());
		const host = append(mainWindow.document.body, $('.monaco-workbench'));
		disposables.add(toDisposable(() => host.remove()));
		const pane = disposables.add(services.createInstance(SearchEditor, new TestEditorGroupView(1)));
		pane.create(host);
		const createInput = (query: string) => disposables.add(services.invokeFunction(getOrMakeSearchEditorInput, {
			from: 'rawData', resultsContents: '', config: { query }, modelUri: resource.with({ fragment: query }),
		}));
		const river = createInput('river');
		const city = createInput('city');
		const show = (input: typeof river) => pane.setInput(input, { preserveFocus: true }, { newInGroup: true }, CancellationToken.None);
		await show(river);
		const first = pane.triggerSearch();
		await started.p;
		await show(city);
		await pane.triggerSearch();
		await finish.complete();
		await first;
		await show(river);
		const result = async (input: typeof river) => (await input.resolveModels()).resultsModel.getLineContent(4);
		assert.deepStrictEqual([await result(river), await result(city)], ['  1: river', '  1: city']);
	});

	test('match foreground preserves normal syntax colors and follows high contrast themes', () => {
		const editor = append(mainWindow.document.body, $('.monaco-editor.vs-dark'));
		disposables.add(toDisposable(() => editor.remove()));
		const stylesheet = append(editor, $('style'));
		stylesheet.textContent = '.test-search-syntax { color: rgb(180, 102, 149); }';
		const match = append(editor, $('span.test-search-syntax.search-editor-find-match-inline'));
		const colors = [mainWindow.getComputedStyle(match).color];
		for (const [theme, foreground] of [['hc-black', '#ffffff'], ['hc-light', '#000000'], ['vs', '']] as const) {
			editor.className = `monaco-editor ${theme}`;
			editor.style.setProperty('--vscode-editor-findMatchHighlightForeground', foreground);
			colors.push(mainWindow.getComputedStyle(match).color);
		}
		assert.deepStrictEqual(colors, ['rgb(180, 102, 149)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)', 'rgb(180, 102, 149)']);
	});

	test('does not delete a replacement model when disposed', () => {
		const modelReference = { resolve: () => Promise.reject(new Error('Not implemented')) };
		searchEditorModelFactory.models.set(resource, modelReference);
		const model = new SearchEditorModel(resource);

		const replacementModelReference = { resolve: () => Promise.reject(new Error('Not implemented')) };
		searchEditorModelFactory.models.set(resource, replacementModelReference);
		model.dispose();

		assert.strictEqual(searchEditorModelFactory.models.get(resource), replacementModelReference);
	});
});
