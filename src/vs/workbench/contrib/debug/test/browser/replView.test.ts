/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IViewContainerModel, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { Repl } from '../../browser/repl.js';
import { IDebugService, IDebugSession, IViewModel, REPL_VIEW_ID } from '../../common/debug.js';
import { createMockDebugModel } from './mockDebugModel.js';

suite('Debug - REPL View', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createView(focusedSession?: IDebugSession) {
		const debugConsole = { wordWrap: true };
		const configurationService = new TestConfigurationService({ debug: { console: debugConsole } });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const model = createMockDebugModel(disposables);
		const viewModel = upcastPartial<IViewModel>({ focusedSession, onDidFocusSession: Event.None, onDidEvaluateLazyExpression: Event.None });
		instantiationService.stub(IDebugService, upcastPartial<IDebugService>({
			getModel: () => model,
			getViewModel: () => viewModel,
			onWillNewSession: Event.None,
			onDidEndSession: Event.None
		}));
		const viewContainer = upcastPartial<ViewContainer>({ id: 'workbench.panel.repl' });
		instantiationService.stub(IViewDescriptorService, upcastPartial<IViewDescriptorService>({
			onDidChangeLocation: Event.None,
			getDefaultContainerById: () => viewContainer,
			getViewDescriptorById: () => null,
			getViewContainerByViewId: () => viewContainer,
			getViewContainerModel: () => upcastPartial<IViewContainerModel>({ title: 'Debug Console', onDidChangeContainerInfo: Event.None }),
			getViewLocationById: () => ViewContainerLocation.Panel
		}));
		const view = disposables.add(instantiationService.createInstance(Repl, { id: REPL_VIEW_ID, title: 'Debug Console' }));

		return {
			view,
			disableWordWrap: () => {
				debugConsole.wordWrap = false;
				configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === 'debug.console.wordWrap' }));
			},
			getCompletionProviderCount: () => instantiationService.get(ILanguageFeaturesService).completionProvider.allNoModel().length
		};
	}

	test('releases the tree when word wrap recreates it and when the view is disposed', () => {
		const { view, disableWordWrap } = createView();
		const getState = () => ({
			wordWrap: !!view.element.querySelector('.repl-tree.word-wrap'),
			trees: view.element.querySelectorAll('.repl-tree > .monaco-list').length,
			styles: view.element.querySelectorAll('.repl > style').length
		});
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Nothing owned by the tree may stay registered on the view.
		const getRegistrations = () => view['_store']['_toDispose'].size;

		view.render();
		const rendered = getState();
		const registrations = getRegistrations();
		disableWordWrap();
		const recreated = { ...getState(), newRegistrations: getRegistrations() - registrations };
		view.dispose();

		assert.deepStrictEqual({ rendered, recreated, disposed: getState() }, {
			rendered: { wordWrap: true, trees: 1, styles: 1 },
			recreated: { wordWrap: false, trees: 1, styles: 1, newRegistrations: 0 },
			disposed: { wordWrap: false, trees: 0, styles: 0 }
		});
	});

	test('removes the completion provider of the focused session when the view is disposed', () => {
		const { view, getCompletionProviderCount } = createView(upcastPartial<IDebugSession>({
			capabilities: { supportsCompletionsRequest: true },
			onDidChangeReplElements: Event.None
		}));

		const created = getCompletionProviderCount();
		view.dispose();

		assert.deepStrictEqual({ created, disposed: getCompletionProviderCount() }, { created: 1, disposed: 0 });
	});
});
